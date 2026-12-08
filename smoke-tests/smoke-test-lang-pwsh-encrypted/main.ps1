$ErrorActionPreference = 'Stop'

if (-not "$env:__VARLOCK_ENV".StartsWith('varlock:v1:')) {
    [Console]::Error.WriteLine('expected an encrypted __VARLOCK_ENV blob')
    exit 1
}

. "$PSScriptRoot/Env.ps1"

# blob is encrypted by varlock run, decrypted here via _VARLOCK_ENV_KEY
$e = Get-Env

if ($e.Port -ne 8080 -or $e.Secret -ne 'shhh') {
    [Console]::Error.WriteLine('unexpected values')
    exit 1
}
if ((Get-EnvSensitiveKeys) -notcontains 'SECRET') {
    [Console]::Error.WriteLine('SECRET not marked sensitive')
    exit 1
}

Write-Output 'OK'
