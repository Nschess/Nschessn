[CmdletBinding()]
param(
    [switch] $Create
)

$ErrorActionPreference = 'Stop'

function Get-CurrentBitLockerState {
    param([Parameter(Mandatory)][string] $MountPoint)
    $volume = Get-BitLockerVolume -MountPoint $MountPoint -ErrorAction Stop
    [pscustomobject]@{
        VolumeStatus = [string] $volume.VolumeStatus
        ProtectionStatus = [string] $volume.ProtectionStatus
        EncryptionMethod = [string] $volume.EncryptionMethod
        EncryptionPercentage = [int] $volume.EncryptionPercentage
    }
}

function Test-Admin {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

if (-not $Create) {
    Write-Output 'Plan only. No disk operation performed.'
    Write-Output 'This script creates one new dynamically expanding VHDX under the current user LocalAppData, initializes only that attached VHDX, formats it NTFS, and enables XTS-AES-256 BitLocker on its new data volume.'
    Write-Output 'C: is read-only checked before and after; it is never initialized, formatted, or encrypted.'
    Write-Output 'Run elevated with -Create only after reviewing this script. You will be asked for a confirmation phrase and a local SecureString password.'
    return
}

if (-not (Test-Admin)) { throw 'Open PowerShell as Administrator and rerun with -Create. No operation was performed.' }

$edition = [string] (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').EditionID
if ($edition -notin @('Professional', 'ProfessionalWorkstation', 'Enterprise', 'Education')) {
    throw "Windows edition '$edition' is not in the supported BitLocker Drive Encryption set. No operation was performed."
}
Import-Module BitLocker -ErrorAction Stop
Import-Module Storage -ErrorAction Stop
foreach ($commandName in @('Get-BitLockerVolume', 'Enable-BitLocker', 'Add-BitLockerKeyProtector', 'Get-DiskImage', 'Get-Disk', 'Initialize-Disk', 'New-Partition', 'Format-Volume')) {
    if (-not (Get-Command $commandName -ErrorAction SilentlyContinue)) { throw "Required Windows command '$commandName' is unavailable. No operation was performed." }
}

$systemDrive = [System.IO.Path]::GetPathRoot($env:SystemRoot).TrimEnd('\')
$cBefore = Get-CurrentBitLockerState -MountPoint $systemDrive
if ($cBefore.VolumeStatus -ne 'FullyDecrypted' -or $cBefore.ProtectionStatus -ne 'Off') {
    throw 'The system volume is not in the owner-confirmed FullyDecrypted/Protection Off state. This workflow will not change it.'
}

$freeBytes = [int64] (Get-PSDrive -Name $systemDrive.TrimEnd(':')).Free
$reserveBytes = [int64] (24GB)
$maxGiB = [math]::Min(80, [math]::Floor(($freeBytes - $reserveBytes) / 1GB))
if ($maxGiB -lt 32) { throw "Only $([math]::Round($freeBytes / 1GB, 1)) GiB is free; at least 56 GiB is required to reserve 24 GiB and create a useful recovery volume." }
$maxMiB = [int64] ($maxGiB * 1024)

$baseDirectory = Join-Path $env:LOCALAPPDATA 'Nschess-Recovery-Encrypted'
$vhdPath = Join-Path $baseDirectory 'nchess-recovery.vhdx'
if (Test-Path -LiteralPath $baseDirectory) { throw "The dedicated path already exists: $baseDirectory. No existing path will be reused or altered." }
if ($vhdPath.Contains('"')) { throw 'The VHDX path contains an unsupported quote character.' }
if ([System.IO.Path]::GetPathRoot($baseDirectory).TrimEnd('\') -ne $systemDrive) {
    throw 'The recovery VHDX path is not on the verified local system drive. No operation was performed.'
}

$driveLetter = @('R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', 'Q', 'P', 'O', 'N', 'M', 'L', 'K', 'J', 'I', 'H', 'G', 'F', 'E', 'D') |
    Where-Object { -not (Test-Path -LiteralPath "$_`:\") -and -not (Get-Volume -DriveLetter $_ -ErrorAction SilentlyContinue) } |
    Select-Object -First 1
if (-not $driveLetter) { throw 'No unused drive letter is available. No operation was performed.' }

$confirmation = Read-Host "Type CREATE-NSCHESS-RECOVERY-VHDX to create a new $maxGiB GiB maximum VHDX on $systemDrive"
if ($confirmation -cne 'CREATE-NSCHESS-RECOVERY-VHDX') { throw 'Confirmation did not match. No disk operation was performed.' }
$password = Read-Host 'Enter a strong unlock password for this recovery volume (input is hidden; do not share it)' -AsSecureString
if ($password.Length -lt 14) { $password.Dispose(); throw 'Use an unlock password of at least 14 characters. No disk operation was performed.' }

$directoryCreated = $false
$vhdCreated = $false
$diskPartFile = Join-Path $env:TEMP ("nchess-vhdx-" + [guid]::NewGuid().ToString('N') + '.txt')
try {
    New-Item -ItemType Directory -Path $baseDirectory -ErrorAction Stop | Out-Null
    $directoryCreated = $true
    $identityName = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    & icacls.exe $baseDirectory '/inheritance:r' '/grant:r' "${identityName}:(OI)(CI)F" 'NT AUTHORITY\SYSTEM:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not restrict the new VHDX directory ACL.' }

    $diskPartCommands = @(
        "create vdisk file=`"$vhdPath`" maximum=$maxMiB type=expandable",
        "select vdisk file=`"$vhdPath`"",
        'attach vdisk',
        'exit'
    )
    Set-Content -LiteralPath $diskPartFile -Value $diskPartCommands -Encoding ASCII
    & diskpart.exe /s $diskPartFile | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'DiskPart could not create and attach the requested new VHDX.' }
    $vhdCreated = Test-Path -LiteralPath $vhdPath
    $image = Get-DiskImage -ImagePath $vhdPath -ErrorAction Stop
    if (-not $image.Attached) { throw 'Windows did not report the exact new VHDX as attached to a disk.' }
    $disks = @($image | Get-Disk -ErrorAction Stop)
    if ($disks.Count -ne 1) { throw 'The exact VHDX did not resolve to exactly one attached disk.' }
    $disk = $disks[0]
    if ($disk.IsSystem -or $disk.IsBoot -or [string] $disk.PartitionStyle -ne 'RAW') {
        throw 'The attached image is not an empty, non-system RAW disk. It will not be initialized.'
    }

    Initialize-Disk -Number $disk.Number -PartitionStyle GPT -ErrorAction Stop | Out-Null
    $partition = New-Partition -DiskNumber $disk.Number -UseMaximumSize -DriveLetter $driveLetter -ErrorAction Stop
    Format-Volume -Partition $partition -FileSystem NTFS -NewFileSystemLabel 'NSCHESS_RECOVERY' -Confirm:$false -ErrorAction Stop | Out-Null
    $mountPoint = "${driveLetter}:"
    $volume = Get-Volume -DriveLetter $driveLetter -ErrorAction Stop
    if ($volume.FileSystem -ne 'NTFS' -or $volume.FileSystemLabel -ne 'NSCHESS_RECOVERY') {
        throw 'The newly formatted target did not verify as the expected NTFS recovery volume.'
    }

    Enable-BitLocker -MountPoint $mountPoint -EncryptionMethod XtsAes256 -UsedSpaceOnly -PasswordProtector -Password $password -SkipHardwareTest -ErrorAction Stop | Out-Null
    $null = Add-BitLockerKeyProtector -MountPoint $mountPoint -RecoveryPasswordProtector -ErrorAction Stop
    $deadline = (Get-Date).AddMinutes(10)
    do {
        Start-Sleep -Seconds 2
        $encrypted = Get-CurrentBitLockerState -MountPoint $mountPoint
        if ($encrypted.VolumeStatus -eq 'FullyEncrypted' -and $encrypted.ProtectionStatus -eq 'On') { break }
    } while ((Get-Date) -lt $deadline)
    if ($encrypted.VolumeStatus -ne 'FullyEncrypted' -or $encrypted.ProtectionStatus -ne 'On' -or $encrypted.EncryptionMethod -ne 'XtsAes256') {
        throw 'The new data volume did not reach verified FullyEncrypted/Protection On/XtsAes256 state. Do not store backup data on it.'
    }
    $protectorTypes = @((Get-BitLockerVolume -MountPoint $mountPoint -ErrorAction Stop).KeyProtector | ForEach-Object { [string] $_.KeyProtectorType })
    if ('Password' -notin $protectorTypes -or 'RecoveryPassword' -notin $protectorTypes) {
        throw 'The volume is encrypted but did not verify both password and recovery-password protectors. Do not store backup data on it.'
    }

    $cAfter = Get-CurrentBitLockerState -MountPoint $systemDrive
    if ($cAfter.VolumeStatus -ne $cBefore.VolumeStatus -or $cAfter.ProtectionStatus -ne $cBefore.ProtectionStatus) {
        throw 'The system-volume BitLocker state changed unexpectedly; stop and investigate before using the recovery volume.'
    }

    Write-Output ([pscustomobject]@{
        Status = 'NEW_RECOVERY_VOLUME_ENCRYPTED_AND_VERIFIED'
        MountPoint = $mountPoint
        VhdxPath = $vhdPath
        MaximumGiB = $maxGiB
        Encryption = $encrypted.EncryptionMethod
        VolumeStatus = $encrypted.VolumeStatus
        ProtectionStatus = $encrypted.ProtectionStatus
        SystemVolumeUnchanged = $true
        RecoveryKey = 'Created but not displayed or written by this script; back it up separately before storing data.'
    } | Format-List | Out-String)
    Write-Output 'Open Control Panel > BitLocker Drive Encryption and use “Back up your recovery key” for this data volume. Store it in a password manager or offline location separate from this PC and VHDX. Do not save it inside the encrypted volume or this repository.'
    Start-Process control.exe -ArgumentList '/name Microsoft.BitLockerDriveEncryption' -ErrorAction SilentlyContinue
} finally {
    Remove-Item -LiteralPath $diskPartFile -Force -ErrorAction SilentlyContinue
    $password.Dispose()
    if (-not $vhdCreated -and $directoryCreated) {
        Remove-Item -LiteralPath $baseDirectory -Force -ErrorAction SilentlyContinue
    }
}
