# Unicorn Chat для Windows

Приложение использует Microsoft Edge WebView2 Runtime и открывает https://chat.unicornchat.biz в отдельном окне. Профиль хранится в каталоге Unicorn Chat внутри AppData.

Сборка для Windows x64 в PowerShell

```powershell
$env:GOOS = "windows"
$env:GOARCH = "amd64"
$env:CGO_ENABLED = "0"
go build -trimpath -ldflags "-H=windowsgui -s -w" -o UnicornChat.exe .
```

При изменении ресурсов обновите объектный файл командой `go run github.com/tc-hib/go-winres@v0.3.3 make --arch amd64`.

Показ активности включается в настройках чата на каждом аккаунте. Приложение распознаёт воспроизведение Spotify и YouTube Music, когда Windows позволяет определить источник, а также открытые окна игр из списка в activity.ps1. Сервер получает только идентификатор сервиса или игры. При закрытии приложения статус исчезает в течение 45 секунд.
