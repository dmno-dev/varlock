# Changelog











## 1.24.1
<sub>2026-12-08</sub>

- [#1333](https://github.com/dmno-dev/varlock/pull/1333)  *(patch)*
  Touch ID unlocks now expire after 5 minutes of inactivity for `keychain()` reads too (previously they lasted until lock, sleep, or the daemon exiting). The prompt also names the project and, when detected, the AI agent making the request

## 1.24.0
<sub>2026-10-29</sub>

- *(minor)* Version bump from group with `varlock` v1.24.0

## 1.23.0
<sub>2026-10-13</sub>

- *(minor)* Version bump from group with `varlock` v1.23.0

## 1.22.0
<sub>2026-10-09</sub>

- *(minor)* Version bump from group with `varlock` v1.22.0

## 1.21.1
<sub>2026-09-29</sub>

- *(patch)* Version bump from group with `varlock` v1.21.1

## 1.21.0
<sub>2026-09-25</sub>

- *(minor)* Version bump from group with `varlock` v1.21.0

## 1.20.0
<sub>2026-09-17</sub>

- *(minor)* Version bump from group with `varlock` v1.20.0

## 1.19.0
<sub>2026-09-12</sub>

- *(minor)* Version bump from group with `varlock` v1.19.0

## 1.18.0
<sub>2026-09-01</sub>

- *(minor)* Version bump from group with `varlock` v1.18.0

## 1.17.1
<sub>2026-08-25</sub>

- *(patch)* Version bump from group with `varlock` v1.17.1

## 1.17.0
<sub>2026-08-18</sub>

- [#1006](https://github.com/dmno-dev/varlock/pull/1006)  *(minor)*
  Native local-encryption helper binaries now ship as per-platform optional dependencies (@varlock/native-helper-*), so npm installs only download the binaries for your own platform (on Linux this includes the Windows helper, which WSL needs)
