$desktop = [Environment]::GetFolderPath('Desktop')
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$bat = Join-Path $PSScriptRoot 'Start-Desktop-App.bat'
$vbs = Join-Path $PSScriptRoot 'launch-hidden.vbs'
$lnk = Join-Path $desktop 'CUE.lnk'
$ws = New-Object -ComObject WScript.Shell
$s = $ws.CreateShortcut($lnk)
$s.TargetPath = 'wscript.exe'
$s.Arguments = '"' + $vbs + '" "' + $bat + '"'
$s.WorkingDirectory = $root
$s.Description = 'CUE - AI Song & Movie Identifier'
$s.IconLocation = (Join-Path $root 'public\icon-192.png') + ',0'
$s.Save()
Write-Output "Created $lnk"
