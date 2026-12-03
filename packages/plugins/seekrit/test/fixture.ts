import {
  createCipheriv, createECDH, generateKeyPairSync, hkdfSync, randomBytes,
} from 'node:crypto';

// Build an encrypted resolve response for a fresh, local-only service token.
// This exercises the bundled SDK and keeps credentials out of the test tree.
export function encryptedEnvironment(values: Record<string, string>) {
  const recipient = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const publicKey = recipient.publicKey.export({ format: 'jwk' });
  const rawPublicKey = Buffer.concat([Buffer.from([4]), Buffer.from(publicKey.x!, 'base64url'), Buffer.from(publicKey.y!, 'base64url')]);
  const privateKey = recipient.privateKey.export({ type: 'pkcs8', format: 'der' });
  const auth = `skt_fixture_v2.${randomBytes(32).toString('base64url')}`;
  const token = `${auth}.${privateKey.toString('base64url')}`;

  const envId = 'app-env';
  const envKey = randomBytes(32);
  const ephemeral = createECDH('prime256v1');
  const sender = ephemeral.generateKeys();
  const salt = randomBytes(32);
  const wrapKey = hkdfSync('sha256', ephemeral.computeSecret(rawPublicKey), salt, 'seekrit/wrap-dek/v1', 32);

  function seal(key: Buffer, data: Buffer, aad?: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    if (aad) cipher.setAAD(Buffer.from(aad));
    const ciphertext = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
    return [iv, ciphertext].map((b) => b.toString('base64url')).join('.');
  }

  const wrappedDek = ['wd1', sender.toString('base64url'), salt.toString('base64url'), seal(Buffer.from(wrapKey), envKey)].join('.');
  const secrets = Object.entries(values).map(([name, value]) => ({
    name,
    ciphertext: `sc1.${seal(envKey, Buffer.from(value), `${envId}/${name}`)}`,
  }));
  return {
    auth,
    token,
    response: {
      scope: {
        orgId: 'org', orgSlug: 'test', appId: 'app', appSlug: 'service', envId, envSlug: 'test',
      },
      layers: [
        {
          source: 'app', environmentId: envId, slug: 'test', wrappedDek, secrets,
        },
      ],
    },
  };
}
