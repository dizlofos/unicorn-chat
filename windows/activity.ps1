$ErrorActionPreference = 'Stop'
# Fixed identifiers are the only output. Window titles and track data stay on this PC.
try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $managerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime]
    $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and
        $_.GetParameters().Length -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    } | Select-Object -First 1
    $task = $asTask.MakeGenericMethod($managerType).Invoke($null, @($managerType::RequestAsync()))
    if ($task.Wait(2000)) {
        $manager = $task.Result
        foreach ($session in $manager.GetSessions()) {
            if ($session.GetPlaybackInfo().PlaybackStatus.ToString() -ne 'Playing') { continue }
            $source = $session.SourceAppUserModelId
            if ($source -match 'Spotify') { 'spotify'; return }
            if ($source -match 'YouTube[ ._-]*Music') { 'youtube-music'; return }
            if ($source -match 'Chrome|MSEdge|Firefox|Brave|Opera|Vivaldi|YouTube') {
                try {
                    $propertiesType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType=WindowsRuntime]
                    $metadataTask = $asTask.MakeGenericMethod($propertiesType).Invoke($null, @($session.TryGetMediaPropertiesAsync()))
                    if (!$metadataTask.Wait(700)) { continue }
                    $track = $metadataTask.Result.Title
                    if (!$track) { continue }
                    $titles = Get-Process -Name chrome,msedge,firefox,brave,opera,vivaldi -ErrorAction SilentlyContinue
                    foreach ($process in $titles) {
                        $title = $process.MainWindowTitle
                        if ($title -match 'YouTube Music' -and $title.IndexOf($track,[StringComparison]::OrdinalIgnoreCase) -ge 0) { 'youtube-music'; return }
                        if ($title -match 'Spotify' -and $title.IndexOf($track,[StringComparison]::OrdinalIgnoreCase) -ge 0) { 'spotify'; return }
                    }
                } catch {}
            }
        }
    }
} catch {}

$games = @{
    RobloxPlayerBeta='roblox'; RobloxPlayerLauncher='roblox'; cs2='cs2'; dota2='dota2';
    'VALORANT-Win64-Shipping'='valorant'; 'FortniteClient-Win64-Shipping'='fortnite';
    Minecraft='minecraft'; MinecraftWindows='minecraft'; GTA5='gta-v'; GTA5_Enhanced='gta-v';
    Overwatch='overwatch'; RocketLeague='rocket-league'; r5apex='apex-legends';
    Terraria='terraria'; StardewValley='stardew-valley'; Hades='hades'
}
foreach ($process in Get-Process) {
    $name = $process.ProcessName
    if ($games.ContainsKey($name) -and $process.MainWindowHandle -ne 0) { $games[$name]; return }
    if ($name -in 'java','javaw' -and $process.MainWindowTitle -match '^Minecraft(?:\s|$)') { 'minecraft'; return }
}
