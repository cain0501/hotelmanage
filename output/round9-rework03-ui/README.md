# Round 9 rework 03 UI evidence

All screenshots are local, synthetic browser evidence for `docs/round9-rework03.md` §5. They are not production captures and contain no real customer or supplier data.

- `before/`：在 `fdfd04a` 的临时 worktree 上采集（旧 UI，仅使用同一套脱敏夹具）。
- `after/`：在本次返工工作树重新采集。
- 每个目录的 `round9-rework03-browser-results.json` 记录视口、渲染数量、卡片/文字/按钮位置、抽屉状态与断言结果。
- `mobile-390-history-closed-after-close.png` 是点击抽屉“关闭”后的额外截图。

## 同场景对照

| 场景 | 修改前 | 修改后 |
| --- | --- | --- |
| 1366 桌面单酒店 | `before/desktop-1366-single.png` | `after/desktop-1366-single.png` |
| 1440 桌面两项 | `before/desktop-1440-two.png` | `after/desktop-1440-two.png` |
| 1440 桌面多项 | `before/desktop-1440-many.png` | `after/desktop-1440-many.png` |
| 1366 筛选后单项 | `before/desktop-1366-filtered-single.png` | `after/desktop-1366-filtered-single.png` |
| 1366 无图/无价/无链接长名称 | `before/desktop-1366-no-image.png` | `after/desktop-1366-no-image.png` |
| 1366 封面加载失败 | `before/desktop-1366-broken-image.png` | `after/desktop-1366-broken-image.png` |
| 768 平板两项 | `before/tablet-768-two.png` | `after/tablet-768-two.png` |
| 390 手机单项 | `before/mobile-390-single.png` | `after/mobile-390-single.png` |
| 390 手机两项 | `before/mobile-390-two.png` | `after/mobile-390-two.png` |
| 360 手机多项 | `before/mobile-360-many.png` | `after/mobile-360-many.png` |
| 390 手机长标题/状态行 | `before/mobile-390-long-title.png` | `after/mobile-390-long-title.png` |
| 390 手机会话收起 | `before/mobile-390-history-closed.png` | `after/mobile-390-history-closed.png` |
| 390 手机会话展开 | `before/mobile-390-history-open.png` | `after/mobile-390-history-open.png` |
| 360 手机会话展开 | `before/mobile-360-history-open.png` | `after/mobile-360-history-open.png` |

`mobile-390-history-keyboard.png` 与 `mobile-390-history-touch-select.png` 是交互前状态；键盘、触屏切换、焦点恢复和发送按钮可达性的实际结果写在对应 `results.json` 中，不靠截图猜测。截图使用仓库内的单张酒店图片作为合规测试夹具，不足以代表真实酒店封面质量；真实酒店资料与图片接入仍按线上验收。
