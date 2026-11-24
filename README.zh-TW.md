# excalidraw-tui

[English](README.md) | 繁體中文

在 [kitty](https://sw.kovidgoyal.net/kitty/) 終端機裡用真正的 Excalidraw 編輯器畫圖，工具和快捷鍵都和 excalidraw.com 一樣。會開啟檔案對話框或下載檔案的選單沒有作用，存檔請用 Ctrl+S，匯出請用 `export` 指令。編輯器跑在 127.0.0.1 上的 headless Chrome 裡，資料不會離開你的電腦。

![終端機、CLI 和編輯器之間的關係](docs/diagrams/architecture.png)

## 需求

- kitty，或其他支援 kitty graphics protocol 和 kitty keyboard protocol 的終端機
- Node.js 24 以上
- Google Chrome，或用 `--browser` 指定任何 Chromium 系的瀏覽器。`--native` 不需要瀏覽器

## 安裝

```bash
npm install -g github:moon-jam/excalidraw-tui
excalidraw-tui drawing.excalidraw
```

npm 安裝時會順便 build 好 CLI。要開發 excalidraw-tui 本身的話，先 clone repo 再執行 `npm ci`，它會照 `package-lock.json` 安裝完全相同的版本並 build，之後用 `node dist/cli.js drawing.excalidraw` 執行。

## 使用方式

檔案不存在時，第一次存檔會建立它。Ctrl+S（或 Cmd+S）存檔，Ctrl+Q 離開；有未存的改動時要按兩次 Ctrl+Q。其他按鍵和滑鼠操作都會送給 Excalidraw，所以它原本的快捷鍵都能用：`r` 矩形、`t` 文字、`a` 箭頭、`l` 線段，雙擊方塊可以在裡面打字。

| 選項             | 意思                                                                                     |
| ---------------- | ---------------------------------------------------------------------------------------- |
| `--scale N`      | 每個 CSS 像素對應幾個終端機像素。retina 螢幕預設 2，其他預設 1                           |
| `--browser PATH` | 改用指定的 Chromium 系瀏覽器，不用 Google Chrome。也可以用 `EXCALIDRAW_TUI_BROWSER` 設定 |
| `--native`       | 在 excalidraw-tui 裡面直接執行 Excalidraw，不用 Chrome。見下一節                         |

不開編輯器，直接把圖匯出成 PNG。匯出和 `--native` 一樣在 excalidraw-tui 裡用 Excalidraw 自己的匯出功能，所以不需要瀏覽器，每次寫出的檔案都一模一樣：

```bash
excalidraw-tui export drawing.excalidraw --out drawing.png --scale 2
```

## 不用瀏覽器：`--native`

`excalidraw-tui --native drawing.excalidraw` 在 excalidraw-tui 自己的 Node 行程裡執行同一個 Excalidraw 編輯器，所以不需要 Chrome、啟動比較快，而且每張畫面都是螢幕的完整解析度。這個模式剛加入，能做的事比 Chrome 編輯器少：

- 可以用：畫矩形、菱形、橢圓、箭頭、線段和手繪筆畫；輸入文字，包括雙擊圖形後輸入圖形裡的標籤、用輸入法打的中文等文字，以及貼上；選取、移動、縮放大小和刪除；用滾輪、按住空白鍵拖曳或手形工具平移畫面；用 Ctrl 加滾輪縮放；復原和重做；用 Ctrl+S 存檔。圖裡原有的文字會顯示出來。
- Excalidraw 的介面會像在 excalidraw.com 上一樣畫在終端機裡：標著各工具字母快捷鍵的工具列（`V` 選取、`R` 矩形、`D` 菱形、`O` 橢圓、`A` 箭頭、`L` 線段、`P` 手繪、`T` 文字、`E` 橡皮擦、`H` 手形，以及鎖定工具）、選取的圖形或目前工具的屬性面板（包括顏色、箭頭和字型的選擇器）、縮放和復原按鈕，以及按右鍵開啟的選單。右鍵選單的「複製」也會把圖形放到系統剪貼簿，可以貼到 excalidraw.com。
- 不提供：主選單、素材庫、插入圖片和「更多工具」選單。

`--native` 用 `@napi-rs/canvas` 套件畫圖，npm 會安裝它為你的平台預先編譯好的執行檔。

## 運作方式

[docs/architecture.md](docs/architecture.md) 從按下一個鍵開始，一路說明它經過終端機、CLI 和 Chrome，再變成一張畫面回來的過程，也說明 `--native` 怎麼不靠 Chrome 執行 Excalidraw。

## 參與開發

[CONTRIBUTING.md](CONTRIBUTING.md) 說明分支、commit 訊息、PR 和檢查的規則。開 PR 前先執行 `scripts/check.sh main`，它跑的檢查和 CI 相同。

`README.md` 和 `README.zh-TW.md` 是同一份內容的英文和繁體中文版本。改其中一份時，要在同一個 PR 一起改另一份；只改一份的話，`scripts/check.sh` 會失敗。

Coding agent 會讀 `.claude/skills/` 裡的 skill：`excalidraw-tui-conventions` 是 repo 規則，`excalidraw-tui-contribute` 用來開 PR，`excalidraw-tui-review` 用來做 review。

## 授權

[MIT](LICENSE)
