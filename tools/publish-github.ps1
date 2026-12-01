# Uploads this folder to GitHub as one commit (there's no git on this PC; uses the gh CLI's API access).
#   powershell -ExecutionPolicy Bypass -File tools\publish-github.ps1 -Message "What changed"
# Publishing is public: only run it when you mean to.
param(
    [string]$Repo = 'dezzrap/dj-tv-guide-web',
    [string]$Branch = 'main',
    [string]$Message = 'Update DJ TV Guide web',
    [string]$Dir = (Split-Path $PSScriptRoot -Parent)
)
$ErrorActionPreference = 'Stop'
$gh = 'C:\Program Files\GitHub CLI\gh.exe'

function Api([string]$method, [string]$path, $body) {
    $tmp = [IO.Path]::GetTempFileName()
    try {
        if ($body) { [IO.File]::WriteAllText($tmp, ($body | ConvertTo-Json -Depth 10 -Compress), (New-Object Text.UTF8Encoding $false)) }
        $args = @('api', '-X', $method, $path)
        if ($body) { $args += @('--input', $tmp) }
        $out = & $gh @args
        if ($LASTEXITCODE -ne 0) { throw "gh api $method $path failed" }
        return ($out -join "`n") | ConvertFrom-Json
    } finally { Remove-Item $tmp -ErrorAction SilentlyContinue }
}

$head = Api GET "repos/$Repo/git/ref/heads/$Branch"
$parent = $head.object.sha
$files = Get-ChildItem $Dir -Recurse -File | Where-Object { $_.FullName -notmatch '\\(\.git|out)\\' -and $_.Name -notmatch '\.(apk|jks)$|^signing' }
$tree = @()
foreach ($f in $files) {
    $rel = $f.FullName.Substring($Dir.Length + 1).Replace('\', '/')
    $blob = Api POST "repos/$Repo/git/blobs" @{ content = [Convert]::ToBase64String([IO.File]::ReadAllBytes($f.FullName)); encoding = 'base64' }
    $tree += @{ path = $rel; mode = '100644'; type = 'blob'; sha = $blob.sha }
    Write-Output "  $rel"
}
# A full tree (no base_tree): files deleted here disappear from GitHub too.
$t = Api POST "repos/$Repo/git/trees" @{ tree = $tree }
$c = Api POST "repos/$Repo/git/commits" @{ message = $Message; tree = $t.sha; parents = @($parent) }
Api PATCH "repos/$Repo/git/refs/heads/$Branch" @{ sha = $c.sha } | Out-Null
Write-Output "Published $($files.Count) files to https://github.com/$Repo ($($c.sha.Substring(0,7)))"
