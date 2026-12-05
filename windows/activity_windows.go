package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	_ "embed"
	"encoding/hex"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	webview "github.com/jchv/go-webview2"
)

//go:embed activity.ps1
var activityScript string

func installActivityBridge(window webview.WebView) error {
	var secret [32]byte
	if _, err := rand.Read(secret[:]); err != nil {
		return err
	}
	token := hex.EncodeToString(secret[:])
	var mu sync.Mutex
	var checked time.Time
	var cached *string
	var checking bool
	if err := window.Bind("unicornActivityNative", func(proof string) *string {
		if subtle.ConstantTimeCompare([]byte(proof), []byte(token)) != 1 {
			return nil
		}
		mu.Lock()
		defer mu.Unlock()
		if !checking && time.Since(checked) >= 8*time.Second {
			checking = true
			go func() {
				activity, err := detectActivity()
				mu.Lock()
				defer mu.Unlock()
				checking = false
				checked = time.Now()
				if err != nil {
					cached = nil
					return
				}
				cached = &activity
			}()
		}
		return cached
	}); err != nil {
		return err
	}
	window.Init(`(() => {
  if (window !== window.top || location.origin !== new URL("` + chatURL + `").origin) return;
  const rpc = window._rpc ??= {nextSeq: 1};
  window.unicornReadActivity = () => new Promise((resolve,reject) => {
   const id=rpc.nextSeq++;
   const timeout=setTimeout(()=>{delete rpc[id];reject(new Error('Desktop activity timed out'));},5000);
   rpc[id]={
    resolve(value){clearTimeout(timeout);resolve(value);},
    reject(error){clearTimeout(timeout);reject(error);}
   };
   window.chrome.webview.postMessage(JSON.stringify({id,method:'unicornActivityNative',params:["` + token + `"]}));
  });
  window.dispatchEvent(new Event('unicorn-desktop-ready'));
 })();`)

	return nil
}

func detectActivity() (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 7*time.Second)
	defer cancel()
	powershell := filepath.Join(os.Getenv("SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	cmd := exec.CommandContext(ctx, powershell, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", activityScript)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
	output, err := cmd.Output()
	return strings.TrimSpace(string(output)), err
}
