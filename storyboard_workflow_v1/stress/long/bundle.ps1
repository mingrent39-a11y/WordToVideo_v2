param([ValidateSet('Atlas','Library','Previews','Complete')][string]$Kind='Atlas')
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../../outputs/long26')).Path
$included = @('atlas','plates','scenes.json')
$suffix = 'scenes'
$landing = ''
if ($Kind -eq 'Library' -or $Kind -eq 'Complete') {
    $included += @('variants','library.json','scenes.html')
    $suffix = 'library'
    if ($Kind -eq 'Library') { $landing = 'scenes.html' }
}
if ($Kind -eq 'Previews') {
    $included = @('previews','cases','inputs','report.html','audit.json','screening.html')
    $landing = 'screening.html'
    $suffix = 'previews'
}
if ($Kind -eq 'Complete') {
    $included += @('previews','cases','frames','art','cameras','inputs','supplement','report.html','audit.json','index.html')
    $suffix = 'complete'
}
$archive = Join-Path $root ('long26-' + $suffix + '.zip')
$inputs = @{}
foreach ($rel in $included) {
    $folder = Join-Path $root $rel
    foreach ($item in (Get-ChildItem -Recurse -File -LiteralPath $folder)) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected link $($item.Name)" }
        $inside = [IO.Path]::GetRelativePath($root,$item.FullName).Replace('\','/')
        if ($inside -eq $landing) { $inside = 'index.html' }
        if ($inside.StartsWith('..') -or $item.Extension -notin @('.json','.html','.jpg','.png','.mp4','.csv','.vtt','.srt','.md','.webp')) { throw "Unexpected file $inside" }
        $inputs.Add($inside,$item)
    }
}
if ($Kind -eq 'Atlas') {
    $declared = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'scenes.json') | ConvertFrom-Json
    if (@($inputs.Keys | Where-Object { $_.EndsWith('.png') }).Count -ne $declared.images) { throw "Image count mismatch" }
} elseif ($Kind -eq 'Library') {
    $declared = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'library.json') | ConvertFrom-Json
    if (@($inputs.Keys | Where-Object { $_.EndsWith('.png') }).Count -ne $declared.total) { throw 'Incomplete scene library' }
    foreach ($record in $declared.images) {
        if (-not $inputs.ContainsKey($record.file) -or -not $inputs.ContainsKey($record.prompt)) { throw $record.file }
    }
} else {
    if (@($inputs.Keys | Where-Object { $_.EndsWith('.mp4') }).Count -ne 10) { throw "Missing preview" }
}
if (-not (Test-Path -LiteralPath $archive)) {
    $zip = [IO.Compression.ZipFile]::Open($archive,[IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($name in ($inputs.Keys | Sort-Object)) {
            $method = if ($inputs[$name].Extension -in @('.json','.csv','.html')) { [IO.Compression.CompressionLevel]::Optimal } else { [IO.Compression.CompressionLevel]::NoCompression }
            $null = [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$inputs[$name].FullName,$name,$method)
        }
    } finally { $zip.Dispose() }
}
$check = [IO.Compression.ZipFile]::OpenRead($archive)
$seen = @{}
try {
    if ($check.Entries.Count -ne $inputs.Count) { throw 'Wrong archive file count' }
    foreach ($part in $check.Entries) {
        $source = $inputs[$part.FullName]
        if ($null -eq $source -or $source.Length -ne $part.Length) {throw $part.FullName}
        $stream = $part.Open()
        try {
            $expected = (Get-FileHash -LiteralPath $source.FullName -Algorithm SHA256).Hash
            $got = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash
            if ($expected -ne $got) {throw $part.FullName}
            $seen.Add($part.FullName,$got)
        } finally { $stream.Dispose() }
    }
} finally { $check.Dispose() }
[PSCustomObject]@{File=$archive; Count=$seen.Count; Bytes=(Get-Item -LiteralPath $archive).Length; SHA256=(Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash} | Format-List
