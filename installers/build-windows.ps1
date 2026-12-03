$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$package = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$version = $package.version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Expected a three-part version number.' }

$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$compiler = Join-Path $framework 'csc.exe'
if (!(Test-Path -LiteralPath $compiler -PathType Leaf)) { throw 'The .NET Framework C# compiler was not found.' }

$bundle = Join-Path $root 'dist\codex-mcp-for-agy'
if (!(Test-Path -LiteralPath (Join-Path $bundle 'scripts\server.cjs') -PathType Leaf)) {
    throw 'Build the plugin with npm run build first.'
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
$output = Join-Path $root 'dist\release'
New-Item -ItemType Directory -Path $output -Force | Out-Null
$zipName = "CODEX-MCP-FOR-AGY-v$version.zip"
$setupName = "CODEX-MCP-FOR-AGY-v$version-windows-setup.exe"
$zip = Join-Path $output $zipName
$setup = Join-Path $output $setupName
$stagedZip = Join-Path $output ([guid]::NewGuid().ToString('N') + '.zip')
$assemblyInfo = Join-Path $output ([guid]::NewGuid().ToString('N') + '.cs')

try {
    [IO.Compression.ZipFile]::CreateFromDirectory($bundle, $stagedZip, [IO.Compression.CompressionLevel]::Optimal, $false)
    "[assembly: System.Reflection.AssemblyVersion(""$version.0"")]" | Set-Content -LiteralPath $assemblyInfo -Encoding ASCII
    $argsForCompiler = @(
        '/nologo', '/target:winexe', '/optimize+', '/platform:anycpu', '/codepage:65001',
        "/r:$(Join-Path $framework 'System.IO.Compression.dll')",
        "/r:$(Join-Path $framework 'System.Windows.Forms.dll')",
        "/resource:$stagedZip,SetupPayload.zip", "/out:$setup", $assemblyInfo, (Join-Path $PSScriptRoot 'WindowsSetup.cs')
    )
    & $compiler @argsForCompiler
    if ($LASTEXITCODE -ne 0) { throw 'The Windows setup build failed.' }

    Move-Item -LiteralPath $stagedZip -Destination $zip -Force
    $sha256 = [Security.Cryptography.SHA256]::Create()
    try {
        $checksums = foreach ($asset in $zip, $setup) {
            $stream = [IO.File]::OpenRead($asset)
            try {
                $hash = [BitConverter]::ToString($sha256.ComputeHash($stream)).Replace('-', '').ToLowerInvariant()
                "$hash  $(Split-Path -Leaf $asset)"
            } finally { $stream.Dispose() }
        }
    } finally { $sha256.Dispose() }
    $checksums | Set-Content -LiteralPath (Join-Path $output 'SHA256SUMS.txt') -Encoding ASCII
    Get-Item -LiteralPath $zip, $setup | Select-Object Name,Length
} finally {
    foreach ($file in $stagedZip, $assemblyInfo) {
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
    }
}
