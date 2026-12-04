package main

import (
	"os"
	"path/filepath"
	"runtime"
	"unsafe"

	webview "github.com/jchv/go-webview2"
	"github.com/jchv/go-webview2/webviewloader"
	"golang.org/x/sys/windows"
)

const chatURL = "https://chat.unicornchat.biz/"
const runtimeURL = "https://developer.microsoft.com/microsoft-edge/webview2/"

var messageBox = windows.NewLazySystemDLL("user32.dll").NewProc("MessageBoxW")
var shellExecute = windows.NewLazySystemDLL("shell32.dll").NewProc("ShellExecuteW")

func main() {
	runtime.LockOSThread()
	version, err := webviewloader.GetInstalledVersion()
	if err != nil || version == "" {
		if dialog("Для запуска нужен Microsoft Edge WebView2 Runtime. Открыть страницу загрузки Microsoft?", 0x24) == 6 {
			open, _ := windows.UTF16PtrFromString("open")
			url, _ := windows.UTF16PtrFromString(runtimeURL)
			shellExecute.Call(0, uintptr(unsafe.Pointer(open)), uintptr(unsafe.Pointer(url)), 0, 0, 1)
		}
		return
	}
	config, err := os.UserConfigDir()
	if err != nil {
		dialog("Не удалось определить папку профиля Windows.", 0x10)
		return
	}
	profile := filepath.Join(config, "Unicorn Chat", "WebView2")
	if err := os.MkdirAll(profile, 0700); err != nil {
		dialog("Не удалось открыть папку профиля Unicorn Chat.", 0x10)
		return
	}
	window := webview.NewWithOptions(webview.WebViewOptions{
		DataPath:  profile,
		AutoFocus: true,
		WindowOptions: webview.WindowOptions{
			Title: "Unicorn Chat", Width: 1080, Height: 760, IconId: 1, Center: true,
		},
	})
	if window == nil {
		dialog("Не удалось открыть окно Unicorn Chat.", 0x10)
		return
	}
	defer window.Destroy()
	_ = installActivityBridge(window)
	window.Navigate(chatURL)
	window.Run()
}

func dialog(message string, style uintptr) uintptr {
	text, _ := windows.UTF16PtrFromString(message)
	caption, _ := windows.UTF16PtrFromString("Unicorn Chat")
	result, _, _ := messageBox.Call(0, uintptr(unsafe.Pointer(text)), uintptr(unsafe.Pointer(caption)), style)
	return result
}
