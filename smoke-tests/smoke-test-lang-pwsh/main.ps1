$ErrorActionPreference = 'Stop'

. "$PSScriptRoot/Env.ps1"
# dot-sourcing again in the same session must reuse the compiled type, not fail in Add-Type
. "$PSScriptRoot/Env.ps1"

$e = Get-Env

if ($e.Port -isnot [long] -or $e.Port -ne 8080 -or $e.Debug -isnot [bool] -or $e.Debug -ne $true) {
    [Console]::Error.WriteLine('unexpected values')
    exit 1
}
# unset optional keys are $null
if ($null -ne $e.OptionalUnset) {
    [Console]::Error.WriteLine('expected OptionalUnset to be $null')
    exit 1
}
if ((Get-EnvSensitiveKeys) -notcontains 'SECRET') {
    [Console]::Error.WriteLine('SECRET not marked sensitive')
    exit 1
}

Write-Output 'OK'
