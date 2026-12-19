#requires -Version 7.0
[CmdletBinding()]
param(
    [string]$Model,
    [ValidateRange(1024,65535)][int]$ModelPort = 8080,
    [ValidateRange(1024,65535)][int]$Port = 8770,
    [string]$Engine = 'openai-compatible',
    [string]$Quant = ''
)
[Console]::InputEncoding = [Console]::OutputEncoding = $OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Stop'
$node = Join-Path $PSScriptRoot '../04_运行环境/node.exe'
if (-not (Test-Path -LiteralPath $node)) { $node = (Get-Command node -CommandType Application).Source }
$settings = @('--port', "$Port")
if ($Model) {
    $settings += @('--model', $Model, '--model-port', "$ModelPort", '--engine', $Engine)
    if ($Quant) { $settings += @('--quant', $Quant) }
}
& $node (Join-Path $PSScriptRoot 'src/server.cjs') @settings
exit $LASTEXITCODE
