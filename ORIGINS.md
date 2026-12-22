# 来源与数据边界

[返回项目首页](README.md)

## 再分发前

这个仓库是「栖 · 自传体记忆系统」的私有审阅版。项目名称与内部源码的历史命名分开保留。`autobiography-darkroom` 是独立内核既有的包名，部分读本仍沿用“回忆暗房”。根包标有 `private: true`，没有配置自动发布。

- [LICENSE](LICENSE) 原样保留日用工程携带的 MIT 版权、许可声明与上游说明。早期桥接与第三方运行时的说明保留其原始语境，不能据此推断本仓库包含那些服务。
- [SurfCore](https://github.com/Mieksido/surfcore) 的历史移植或启发见 [联想](src/memory-associate.js)、[容量](src/memory-capacity.js)、[分析索引](src/memory-analysis-index.js)，参阅[上游许可](https://github.com/Mieksido/surfcore/blob/main/LICENSE)。保留原始署名与声明。公开发行前需再次检查每项来源和授权范围。
- 复验使用合成记录。历史试验的两组外部汇总在复验预期表单列，不参与 43 项离线检查。没有打包外部评测数据集、第三方模型权重或第三方运行时。
- 封面是为本项目生成的原创场景插画，使用 OpenAI 图像生成工具制作。信件、插画和项目标识的再使用条件需在公开前单独确认。

## 哪些部分可能联网

示例、网页、内核测试和文档列出的复验不要求连接账号。以下模块保留了日用系统里的可选能力。它们未随仓库附带服务地址配置、账号或密钥。

| 模块 | 真正接入时要留意的事 |
|---|---|
| [梗概草案](src/memory-gist-draft-llm.js) 与 [网络适配](src/web-search.js) | 可读取宿主配置并发起外部请求。请逐项审定出站内容、凭据范围和费用 |
| [向量记忆](src/vector-memory.js) | 嵌入服务的部署位置和访问凭据由接入方管理 |
| [本地细读](src/autobiography/bge-cpu.mjs) | 可选模型文件与平台约束详见[内核说明](src/autobiography/README.md) |

请先在空白、隔离的环境里用虚构材料试跑。不要把现有账号目录复制到项目里。
