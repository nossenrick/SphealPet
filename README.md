# 海豹球桌宠 · SphealPet

一只会在任务栏上打滚的海豹球。摸摸它的小脸，它会眯起眼睛摇尾巴。等它玩累了，还会抱着浮冰打瞌睡。

**[下载 Windows 版（64 位，免安装）](https://github.com/nossenrick/SphealPet/releases/latest/download/SphealPet-Windows-x64.zip)**　·　[版本与校验值](https://github.com/nossenrick/SphealPet/releases/latest)

> 非官方宝可梦同人作品，永久免费，禁止商用、倒卖和收费分发。宝可梦及海豹球相关权利归原权利人所有。[同人声明](FAN_NOTICE.md) · [使用许可](LICENSE)

<p align="center"><img src="docs/preview.png" width="380" alt="海豹球站在浮冰上顶苹果，还有挥手、拍手和打瞌睡的样子"></p>

## 把它带到桌面上

1. 从上方链接下载 **SphealPet-Windows-x64.zip**，完整解压后双击 **SphealPet.exe**。无需另装 Node.js。
2. 海豹球会从屏幕上方掉下来。右键点它，可以调大小、开关声音或选择动作。
3. 要让它暂时躲起来，单击系统托盘里的海豹球。再点一下就会回来。要彻底退出，请在右键菜单里选择「退出」。

程序未进行数字签名。如遇系统安全提示，请先核对下载地址和发布页的 SHA-256 校验值。请勿关闭系统防护。

## 和海豹球玩

| 你可以试试 | 它会做什么 |
| --- | --- |
| 在脸上来回轻轻蹭 | 眯眼、冒爱心、摇尾巴 |
| 点一下鳍、尾巴或苹果 | 拍拍手、摇尾巴或抛接苹果 |
| 按住拖动，再松手 | 被拎起来扑腾，落地弹几下再滚走 |
| 双击身体 | 翻一个跟头 |
| 右键选「打瞌睡」 | 仰头打哈欠，接着一点一点地打盹 |
| 右键选「睡觉」 | 仰天大睡或侧躺打呼 |

本版使用程序合成音效。桌宠在本机读取鼠标位置来响应互动，偏好设置保存在本机用户目录。

## 给想看代码的朋友

仓库公开程序源码，采用[非商业使用许可](LICENSE)。GitHub 自动生成的 Source code 压缩包不含模型和图标，无法直接运行桌宠。**只想玩的话，请下载上面的 Windows 版。**

- `src/main.js` 管理 Electron 窗口、托盘和鼠标交互，`src/preload.js` 提供进程间通信接口。
- `src/app.js` 负责动作和物理效果，`src/rig.js` 负责模型部件、表情和卡通渲染，`src/audio.js` 负责音效。
- 开发环境为 Windows x64 和 Node.js 22.12 或以上版本。使用 `npm ci` 安装依赖。运行与构建需自行准备有权使用的兼容资源，包括 `model/spheal.glb`、`model/ice_floe.glb` 和 `assets/icon.png`、`assets/icon.ico`。模型节点需与 `src/rig.js` 匹配。
- 资源齐备后使用 `npm start` 启动，使用 `npm run build:exe` 生成便携版。

## 同人及版权说明

本项目由爱好者独立制作，与宝可梦官方无隶属或合作关系，未经官方授权或认可。宝可梦（Pokémon）、海豹球（Spheal）的名称、角色形象与相关商标和著作权归各自权利人所有。

© Pokémon/Nintendo/Creatures/GAME FREAK

请保留[同人声明](FAN_NOTICE.md)及[第三方软件声明](THIRD_PARTY_NOTICES.md)。请勿将运行时模型拆分后另行传播、售卖或用于其他项目。
