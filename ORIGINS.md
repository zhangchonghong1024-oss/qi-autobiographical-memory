# 来源与数据边界

[返回项目首页](README.md)

## 再分发前

这里是「栖-自传体记忆系统」的源码仓库。`autobiography-darkroom` 是独立内核既有的包名，部分读本仍沿用“回忆暗房”。根包标有 `private: true`，用于防止误发到 npm。下载源码后即可按[复验指南](VERIFICATION.md)在本机运行。

- [LICENSE](LICENSE) 原样保留日用工程携带的 MIT 版权、许可声明与上游说明。早期桥接与第三方运行时的说明保留其原始语境，不能据此推断本仓库包含那些服务。
- [SurfCore](https://github.com/Mieksido/surfcore) 的历史移植或启发见 [联想](src/memory-associate.js)、[容量](src/memory-capacity.js)、[分析索引](src/memory-analysis-index.js)。对应上游文件位于 `kernel/memory/`。这三个上游文件在历史提交 `e0c591e9787d13a3d1d91a06fbfeac33f8839806` 与 `v0.8.11-pre-release.1` 中逐字节一致。两版的许可文本有别。早期提交的许可与[根目录原件](LICENSE)仅换行不同，后者的[非商业使用许可原文](third-party/SurfCore-v0.8.11-LICENSE.txt)一并附上。复用时请核对具体来源版本并保留相应声明。
- 复验使用合成记录。历史试验的两组外部汇总在复验预期表单列，不参与 43 项离线检查。没有打包外部评测数据集、第三方模型权重或第三方运行时。
- 封面是为本项目生成的原创场景插画，使用 OpenAI 图像生成工具制作。信件、插画和项目标识未单独声明再使用条件，若要单独使用，请先与作者确认。

## 哪些部分可能联网

示例、网页、内核测试和文档列出的复验不要求连接账号。以下模块保留了日用系统里的可选能力。它们未随仓库附带服务地址配置、账号或密钥。

| 模块 | 真正接入时要留意的事 |
|---|---|
| [梗概草案](src/memory-gist-draft-llm.js) 与 [网络适配](src/web-search.js) | 可读取宿主配置并发起外部请求。请逐项审定出站内容、凭据范围和费用 |
| [向量记忆](src/vector-memory.js) | 嵌入服务的部署位置和访问凭据由接入方管理 |
| [本地细读](src/autobiography/bge-cpu.mjs) | 可选模型文件与平台约束详见[内核说明](src/autobiography/README.md) |

请先在空白、隔离的环境里用虚构材料试跑。不要把现有账号目录复制到项目里。
