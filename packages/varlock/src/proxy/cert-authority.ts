import { webcrypto } from 'node:crypto';
import { isIP } from 'node:net';

import { AsnConvert, OctetString } from '@peculiar/asn1-schema';
import {
  Certificate, TBSCertificate, Version, Validity, Name,
  RelativeDistinguishedName, AttributeTypeAndValue, AttributeValue,
  SubjectPublicKeyInfo, Extension, Extensions,
  BasicConstraints, id_ce_basicConstraints as OID_BASIC_CONSTRAINTS,
  KeyUsage, KeyUsageFlags, id_ce_keyUsage as OID_KEY_USAGE,
  ExtendedKeyUsage, id_ce_extKeyUsage as OID_EXT_KEY_USAGE, id_kp_serverAuth as OID_KP_SERVER_AUTH,
  SubjectAlternativeName, id_ce_subjectAltName as OID_SUBJECT_ALT_NAME, GeneralName,
  SubjectKeyIdentifier, id_ce_subjectKeyIdentifier as OID_SUBJECT_KEY_IDENTIFIER,
  AuthorityKeyIdentifier, KeyIdentifier, id_ce_authorityKeyIdentifier as OID_AUTHORITY_KEY_IDENTIFIER,
} from '@peculiar/asn1-x509';
import { ecdsaWithSHA256, ECDSASigValue } from '@peculiar/asn1-ecc';

/**
 * In-memory ephemeral certificate authority for the MITM proxy.
 *
 * Builds X.509 certs directly from the low-level @peculiar/asn1-* ASN.1
 * structures plus the platform WebCrypto (Node/Bun native), rather than
 * @peculiar/x509 or an `openssl` subprocess. Wins:
 *  - Private keys (CA + per-host leaf) never touch disk — only the public CA
 *    cert is written out, for child trust. Closes the "same-user reads the key
 *    from /tmp" exposure, especially after a crash.
 *  - No `openssl` subprocess dependency, which matters for the `bun --compile`
 *    binary where a compatible openssl can't be assumed on the target machine.
 *  - No @peculiar/x509 prebundle (which drags in tsyringe + reflect-metadata and
 *    can't be tree-shaken). We only need self-signed CA + leaf minting, so the
 *    handful of asn1 structures used here bundle to a fraction of the size.
 *
 * EC P-256 is used throughout: leaf certs are minted per-host on first CONNECT
 * (in the request hot path), and EC keygen is ~milliseconds vs RSA-2048's tens
 * to hundreds. API clients (Node, python, curl, git) all accept ECDSA P-256.
 */

// Prefer the global WebCrypto (present in Bun and Node 18+); fall back to the
// node:crypto webcrypto export for older Node.
const cryptoApi: Crypto = (globalThis.crypto as Crypto | undefined) ?? (webcrypto as unknown as Crypto);

const KEY_ALG = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SIGNING_ALG = { name: 'ECDSA', hash: 'SHA-256' } as const;
/**
 * Per-host leaf lifetime. Short on purpose: a long-running proxy re-mints a
 * host's leaf before it lapses (see `getOrCreateHostMitmServer` in
 * runtime-proxy.ts), so a leaf only needs to cover the gap between re-mints.
 */
const LEAF_VALIDITY_DAYS = 3;
/**
 * How long a CA is valid, both a session's in-memory CA and a persisted one
 * (`--persist-ca`). Effectively indefinite (10 years, the same convention as
 * mkcert/Caddy local roots): any expiry is an outage for clients still running
 * when it hits, since they were handed this CA at startup and cannot pick up a
 * new one, and it buys no security here. Nothing checks revocation for this CA,
 * and it is only ever trusted by clients this proxy handed it to, so a leaked
 * key is answered by restarting (and, if persisted, deleting the file), not by
 * waiting. A session CA's key never even leaves the process. The short-lived
 * material that does matter is the per-host leaf certs.
 *
 * Not literally "no expiry" (RFC 5280's 9999-12-31): a year past 2049 has to be
 * encoded as GeneralizedTime, a far less trodden path through TLS verifiers, and
 * a bounded life means a forgotten cert directory does not stay valid forever.
 */
const CA_VALIDITY_DAYS = 3650;

// P-256 signatures are two 32-byte integers (r, s).
const P256_POINT_SIZE = 32;

// OID for id-at-commonName (2.5.4.3), the CN attribute of a distinguished name.
const ID_AT_COMMON_NAME = '2.5.4.3';

export type EphemeralCa = {
  privateKey: CryptoKey;
  /** Issuer DN of the CA, reused as the issuer field of every minted leaf. */
  issuerName: Name;
  /** The CA's subject key identifier, embedded as each minted leaf's AKI so chains build under strict verifiers. */
  subjectKeyId: ArrayBuffer;
  certPem: string;
  /** When this CA stops being trusted, so a persisted one can be rotated before it expires. */
  notAfter: Date;
};

export type MintedHostCert = {
  keyPem: string;
  certPem: string;
  /** When this leaf stops being valid, so a long-running proxy can re-mint it in time. */
  notAfter: Date;
};

function validityWindow(days: number): { notBefore: Date; notAfter: Date } {
  const notBefore = new Date();
  const notAfter = new Date(notBefore.getTime() + days * 24 * 60 * 60 * 1000);
  return { notBefore, notAfter };
}

async function generateKeyPair(): Promise<CryptoKeyPair> {
  return cryptoApi.subtle.generateKey(KEY_ALG, true, ['sign', 'verify']) as Promise<CryptoKeyPair>;
}

/** A single-CN distinguished name (`CN=<value>`), UTF-8 encoded so IP literals with `:` are valid. */
function commonNameDn(value: string): Name {
  return new Name([
    new RelativeDistinguishedName([
      new AttributeTypeAndValue({
        type: ID_AT_COMMON_NAME,
        value: new AttributeValue({ utf8String: value }),
      }),
    ]),
  ]);
}

// Strip leading zero bytes, then prepend one back if the top bit is set, so the
// value encodes as a positive, minimally-encoded DER INTEGER. Both halves
// matter: a leading 0x00 followed by a byte with a clear top bit is non-minimal
// and strict parsers (OpenSSL raises ASN1_R_ILLEGAL_PADDING) reject the cert.
function trimToPositiveInteger(input: Uint8Array): ArrayBuffer {
  let bytes = input;
  let i = 0;
  while (i < bytes.length - 1 && bytes[i] === 0) i++;
  bytes = bytes.slice(i);
  if (bytes[0] > 0x7F) {
    const prefixed = new Uint8Array(bytes.length + 1);
    prefixed.set(bytes, 1);
    return prefixed.buffer;
  }
  return bytes.buffer as ArrayBuffer;
}

/** Random positive 16-byte serial number as an ASN.1 INTEGER-ready ArrayBuffer. */
function generateSerialNumber(): ArrayBuffer {
  return trimToPositiveInteger(cryptoApi.getRandomValues(new Uint8Array(16)));
}

function extension(extnID: string, critical: boolean, value: unknown): Extension {
  return new Extension({ extnID, critical, extnValue: new OctetString(AsnConvert.serialize(value)) });
}

function pemEncode(label: string, der: ArrayBuffer): string {
  const b64 = Buffer.from(der).toString('base64');
  const wrapped = b64.match(/.{1,64}/g)?.join('\n') ?? b64;
  return `-----BEGIN ${label}-----\n${wrapped}\n-----END ${label}-----\n`;
}

async function exportPrivateKeyPem(key: CryptoKey): Promise<string> {
  const pkcs8 = await cryptoApi.subtle.exportKey('pkcs8', key);
  return pemEncode('PRIVATE KEY', pkcs8);
}

/** Convert a raw WebCrypto ECDSA signature (r||s) to a DER-encoded ECDSA-Sig-Value. */
function rawEcdsaToDer(raw: ArrayBuffer): ArrayBuffer {
  const bytes = new Uint8Array(raw);
  const sig = new ECDSASigValue();
  sig.r = trimToPositiveInteger(bytes.slice(0, P256_POINT_SIZE));
  sig.s = trimToPositiveInteger(bytes.slice(P256_POINT_SIZE, P256_POINT_SIZE * 2));
  return AsnConvert.serialize(sig);
}

async function signCertificate(
  tbs: TBSCertificate,
  signingKey: CryptoKey,
): Promise<string> {
  const tbsDer = AsnConvert.serialize(tbs);
  const rawSig = await cryptoApi.subtle.sign(SIGNING_ALG, signingKey, tbsDer);
  const cert = new Certificate({
    tbsCertificate: tbs,
    signatureAlgorithm: ecdsaWithSHA256,
    signatureValue: rawEcdsaToDer(rawSig),
  });
  return pemEncode('CERTIFICATE', AsnConvert.serialize(cert));
}

async function subjectPublicKeyInfo(publicKey: CryptoKey): Promise<SubjectPublicKeyInfo> {
  const spki = await cryptoApi.subtle.exportKey('spki', publicKey);
  return AsnConvert.parse(spki, SubjectPublicKeyInfo);
}

/** RFC 5280 method-1 key identifier: SHA-1 of the subjectPublicKey BIT STRING contents. */
async function keyIdentifierFor(publicKey: CryptoKey): Promise<ArrayBuffer> {
  const spki = await subjectPublicKeyInfo(publicKey);
  return cryptoApi.subtle.digest('SHA-1', spki.subjectPublicKey);
}

/**
 * Generate a fresh in-memory CA. Private key stays in memory; only the cert is
 * exported, unless persisted (see `exportCaPrivateKeyPem` / `loadCa`).
 * `validityDays` defaults to `CA_VALIDITY_DAYS`; tests pass shorter lives.
 */
export async function createEphemeralCa(validityDays = CA_VALIDITY_DAYS): Promise<EphemeralCa> {
  const keys = await generateKeyPair();
  const { notBefore, notAfter } = validityWindow(validityDays);
  const issuerName = commonNameDn('varlock-proxy-ca');
  const subjectKeyId = await keyIdentifierFor(keys.publicKey);

  const tbs = new TBSCertificate({
    version: Version.v3,
    serialNumber: generateSerialNumber(),
    signature: ecdsaWithSHA256,
    issuer: issuerName,
    validity: new Validity({ notBefore, notAfter }),
    subject: issuerName,
    subjectPublicKeyInfo: await subjectPublicKeyInfo(keys.publicKey),
    extensions: new Extensions([
      extension(OID_BASIC_CONSTRAINTS, true, new BasicConstraints({ cA: true })),
      // eslint-disable-next-line no-bitwise -- combining KeyUsage flags is the intended bitmask API
      extension(OID_KEY_USAGE, true, new KeyUsage(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign)),
      // RFC 5280 requires an SKI on CA certs; strict verifiers (python 3.13+
      // sets VERIFY_X509_STRICT by default) reject chains without it.
      extension(OID_SUBJECT_KEY_IDENTIFIER, false, new SubjectKeyIdentifier(subjectKeyId)),
    ]),
  });

  const certPem = await signCertificate(tbs, keys.privateKey);
  return {
    privateKey: keys.privateKey, issuerName, subjectKeyId, certPem, notAfter,
  };
}

/**
 * Export a CA's private key as PKCS#8 PEM, for the one case where it must
 * outlive the process: a long-lived broker whose CA has to survive a restart
 * (see `proxy start --persist-ca`). Writing it to disk is a real tradeoff, so
 * it is opt-in and only sound where the proxy runs alone.
 */
export async function exportCaPrivateKeyPem(ca: EphemeralCa): Promise<string> {
  return exportPrivateKeyPem(ca.privateKey);
}

function pemDecode(pem: string): ArrayBuffer {
  const body = pem.replace(/-----(BEGIN|END)[^-]+-----/g, '').replace(/\s+/g, '');
  const buf = Buffer.from(body, 'base64');
  // Buffer.from can allocate from a shared pool, so `.buffer` is not the DER on
  // its own — slice to this buffer's own range.
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

/**
 * Rebuild a CA from a previously exported cert + private key. Issuer DN and
 * subject key identifier are read back off the cert, so a reloaded CA mints
 * leaves that chain exactly like the original.
 */
export async function loadCa(certPem: string, keyPem: string): Promise<EphemeralCa> {
  const privateKey = await cryptoApi.subtle.importKey('pkcs8', pemDecode(keyPem), KEY_ALG, true, ['sign']);
  const cert = AsnConvert.parse(pemDecode(certPem), Certificate);
  const { tbsCertificate: tbs } = cert;
  const subjectKeyId = await cryptoApi.subtle.digest('SHA-1', tbs.subjectPublicKeyInfo.subjectPublicKey);
  return {
    privateKey,
    issuerName: tbs.subject,
    subjectKeyId,
    certPem,
    notAfter: tbs.validity.notAfter.getTime(),
  };
}

/** Mint a leaf cert for a host, signed by the CA. Both keys stay in memory. */
export async function createHostCert(ca: EphemeralCa, host: string): Promise<MintedHostCert> {
  const keys = await generateKeyPair();
  const window = validityWindow(LEAF_VALIDITY_DAYS);
  const { notBefore } = window;
  // Never outlive the issuing CA: a leaf past its CA's notAfter fails
  // verification anyway, and reporting the real limit stops the runtime from
  // re-minting a leaf that can't get any longer.
  const notAfter = window.notAfter.getTime() > ca.notAfter.getTime() ? new Date(ca.notAfter) : window.notAfter;

  // IP-literal hosts need an IP SAN (clients verify IPs against iPAddress, not
  // dNSName); hostnames use a DNS SAN.
  const sanEntry = isIP(host)
    ? new GeneralName({ iPAddress: host })
    : new GeneralName({ dNSName: host });

  const tbs = new TBSCertificate({
    version: Version.v3,
    serialNumber: generateSerialNumber(),
    signature: ecdsaWithSHA256,
    issuer: ca.issuerName,
    validity: new Validity({ notBefore, notAfter }),
    subject: commonNameDn(host),
    subjectPublicKeyInfo: await subjectPublicKeyInfo(keys.publicKey),
    extensions: new Extensions([
      extension(OID_BASIC_CONSTRAINTS, true, new BasicConstraints({ cA: false })),
      extension(OID_KEY_USAGE, true, new KeyUsage(KeyUsageFlags.digitalSignature)),
      extension(OID_EXT_KEY_USAGE, false, new ExtendedKeyUsage([OID_KP_SERVER_AUTH])),
      extension(OID_SUBJECT_ALT_NAME, false, new SubjectAlternativeName([sanEntry])),
      // Strict verifiers (python 3.13+ sets VERIFY_X509_STRICT by default)
      // require an AKI on non-self-issued certs matching the issuer's SKI, and
      // recommend an SKI on every cert (RFC 5280).
      extension(OID_SUBJECT_KEY_IDENTIFIER, false, new SubjectKeyIdentifier(await keyIdentifierFor(keys.publicKey))),
      extension(OID_AUTHORITY_KEY_IDENTIFIER, false, new AuthorityKeyIdentifier({
        keyIdentifier: new KeyIdentifier(ca.subjectKeyId),
      })),
    ]),
  });

  const certPem = await signCertificate(tbs, ca.privateKey);
  const keyPem = await exportPrivateKeyPem(keys.privateKey);
  return { keyPem, certPem, notAfter };
}
