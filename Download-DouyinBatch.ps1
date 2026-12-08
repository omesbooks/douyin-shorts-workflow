[CmdletBinding(DefaultParameterSetName = 'ByUrl')]
param(
    [Parameter(Mandatory, ParameterSetName = 'ByUrl')]
    [string[]]$Url,

    [Parameter(Mandatory, ParameterSetName = 'ByList')]
    [string]$UrlList,

    [string]$Destination = (Join-Path $PSScriptRoot 'downloads'),

    [string]$EdgeProfile
)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) {
    throw 'This download step requires Windows and an interactive Edge session.'
}
if ($PSCmdlet.ParameterSetName -eq 'ByList') {
    $Url = @(Get-Content -LiteralPath $UrlList | ForEach-Object { $_.Trim() } |
        Where-Object { $_ -and -not $_.StartsWith('#') })
}
if (-not $Url.Count) { throw 'No Douyin links were supplied.' }

$Destination = [IO.Path]::GetFullPath($Destination)
[void][IO.Directory]::CreateDirectory($Destination)
foreach ($link in $Url) {
    $arguments = @{ Url = $link; Destination = $Destination }
    if ($EdgeProfile) { $arguments.EdgeProfile = $EdgeProfile }
    & (Join-Path $PSScriptRoot 'Download-DouyinFromEdge.ps1') @arguments
}
