# FightServer

`server.ts` 的 `FightServer` 使用 `@mosnpm/tb` 管理战斗，网络层直接使用普通 `IOServer`。`index.ts` 分别创建两者，再调用 `network.ts` 的 `bindFightServer` 绑定战斗协议。需要 Node.js 22.18+。资源继续使用现有 `resource` 目录链接，不复制、不修改 tb 的表格。

在此目录启动服务端：

```powershell
pnpm start
```

另开终端，在 FightMud 目录执行 `pnpm start`，连接后输入 `fight 361` 才进入战斗，该配置默认攻方=354、守方=352、seed=0。战斗结束返回大厅，可以保持连接再次发起；服务端默认监听8080端口。每个连接拥有独立战斗，断线、退出和服务端关闭均清理战斗及等待计时器。

服务端启动后也会打开 readline 控制台：

```text
FightServer > fights        查看当前有哪些战斗
FightServer > fight 1       查看运行fid=1的战斗详情及双方单位
FightServer > status        查看连接数、战斗数、全局规则及模式
FightServer > help          查看帮助
FightServer > quit          关闭服务端并清理战斗、连接和等待计时器
```

`list` 是 `fights` 的别名。战斗列表包含运行fid、配置ID、来源ID、当前回合和等待输入的单位；详情显示双方单位UID、位置、生命和法力。来源ID由网络入口或宿主分配，例如 `ioserver:1:1`。这里查询的是运行fid，与FightMud中 `fight 361` 使用的战斗配置ID不同。查询不会推进战斗。Ctrl+C同样关闭服务端；标准输入结束仅关闭控制台，网络服务继续运行，便于无交互启动。

服务端参数：

```powershell
pnpm start --port 8080 --global 371 --action-ms 150
```

支持以下等价写法：

```powershell
node src/index.ts -g 1 -p 100
node src/index.ts -global 1 -port 100
node src/index.ts --global 1 --port 100
```

- `--global 371`：PC，逐单位输入；372：西游，每轮收齐玩家和宠物指令；373：烟雨，自动普攻并接受即时技能。
- `--env 路径`：使用指定的.env文件；显式指定的文件不存在会报错。
- `--action-ms 150`：未启用渲染确认的宿主在行动/回合之间等待的毫秒数；FightMud启用确认后改为等待实际播放完成，不使用此固定延时。
- `--data 路径`：覆盖JSON资源目录；默认路径相对于程序文件，支持从其他工作目录运行。

也可以直接修改本目录的 `.env`，再执行 `pnpm start`：

```dotenv
# 371=PC，372=西游，373=烟雨
GLOBAL=372
```

global的优先级为：`--global` 启动参数 → 进程环境变量 `GLOBAL` → `.env` 中的 `GLOBAL` → 默认371。默认始终读取FightServer目录的 `.env`，不随工作目录变化；该文件不存在时使用环境变量或默认值。使用 `pnpm start --global 373` 可覆盖.env的设置，或通过 `pnpm start --env ./test.env` 选择其他配置文件。启动日志和 `status` 会显示实际生效的global和模式。

tb 的全局规则属于进程共享状态，因此同一服务实例固定一份规则。不同模式请使用不同进程和端口。两端需要使用相同资源与兼容的库版本。若资源链接失效，可在本目录执行已有 `link.bat` 重新创建链接（已有链接无需重复创建）。

协议定义位于 `../FightShared/src/protocol.ts`，两个项目和共享目录需保留当前相对位置。请求使用RPC，结果为 `[0, 数据]` 或 `[1, 错误说明]`：

| 请求 | 参数 | 作用 |
| --- | --- | --- |
| Catalog | 无 | 查询战斗、队伍和服务端规则 |
| Start | `{fightId, aside?, dside?, seed?, waitRender?}` | 建队并启动战斗；返回运行fid；FightMud传waitRender=true |
| Input | `{fid, requestId, turn, uid, input}` | 在当前窗口为所属单位输入 |
| Stop | 无 | 退出本连接的战斗 |
| RecordList | `fightId` | 列出该配置的录像文件，按数值序号排序 |
| Record | `fightId, index` | 返回指定录像文件内容，找不到或版本不兼容时返回错误 |

fight表的 `autoRecord: true` 开启自动录像，当前361、362已开启。三种循环保存全部bcMsg批次，仅在攻方正常获胜后写入 `./record/f361_1.json`、`f361_2.json` 等文件，目录相对启动工作目录。`new FightServer({ recordDir })` 可覆盖目录。重启从已有最大序号继续，文件独占创建以防覆盖。保存失败会记录服务端错误，仍完成战斗会话清理。

JSON首字段为全局协议 `version`（当前1），随后保存fightId、fid、seed、globalId、map与messages；版本不写进bcMsg。修改广播协议时递增tb的 `FIGHT_RECORD_VERSION`，并在 `FightRecord.upgrade()` 增加旧版转换。首版尚无历史转换，未知版本直接拒绝。FightMud通过 `rlist 361` 查询，`record 361 1` 或 `r 361 1` 播放。FightRecord统一提供append/save及静态create/load/list/upgrade；本宿主只保存recordDir配置，并在结束时调用loop.record.save(recordDir)，不再单独维护RecordStore。

服务端通知包括 Battle（tb原始增量消息）、Waiting（输入窗口、技能CD/费用、备用宠物）、Hint（校验提示）、Draw（请求确认描写已播完）、Finished（结束或取消）。启用waitRender后，宿主收到Draw中的 `{fid, renderId}`，播放完之前的消息再通过普通消息Rendered原样回报；战斗层的 `rendered(ownerId, request)` 核对来源和编号后释放等待。重复或过期确认无效，断线、停止或关闭服务会释放等待。输入只接收cmd/skill/target/summon，服务端核对连接归属、fid、窗口和回合，再交给tb校验。

验证：

```powershell
pnpm test
```

测试通过真实WebSocket连接验证三种循环、客户端状态一致性、非法输入、连接归属及战斗回收，并直接运行FightMud的终端交互。测试需要相邻FightMud项目的现有依赖。

源码和测试全部使用 TypeScript。启动使用 Node.js 原生 TypeScript 类型擦除，不生成 JavaScript 文件；执行 `pnpm typecheck` 进行严格类型检查，`pnpm test` 会先检查类型再运行测试。

TypeScript 源码统一位于 `src/`，入口为 `src/index.ts`，测试位于 `src/test/`，共享协议为 `../FightShared/src/protocol.ts`。`resource` 链接、`.env` 和项目配置仍位于项目根目录。

阅读战斗创建流程时，从 `server.ts` 的 `startBattle` 开始：`parseBattleOptions` 校验请求，`createBattleSides` 创建队伍，`bindBattleMessages` 绑定消息，`bindInputWindows` 适配三种输入模式，`scheduleBattle` 延后启动，`finishBattle` 发送结束通知。绘制等待由 `waitForDraw` 处理，资源回收仍集中在 `release/stopBattle`。

战斗层通过 `BattlePeer` 接收来源ID和事件回调，不依赖网络类型。`startBattle(peer, options)` 发起战斗，`submit(peer.id, request)` 输入，`stopBattle(peer.id, reason)` 结束该来源的战斗；`peer.notify` 收到battle、waiting、hint、draw、finished五类事件。可以直接传本地回调，也可以在上游消息处理函数中按业务用户创建不同的peer。开启渲染确认的本地宿主在处理完draw之前的消息后调用 `rendered(peer.id, request)`。

网络对象不在构造函数中处理战斗协议，组装入口显式绑定：

```ts
const fights = new FightServer({ globalId: 1 });
const network = new IOServer('FightNetwork', logger);
const stopNetworkBattles = bindFightServer(network, fights);
await network.listen(8080);

// 宿主关闭此入口时，先回收它的战斗，再关闭连接。
stopNetworkBattles();
network.close();
```

已有的IOClient也能接入，绑定代码同样位于 `network.ts`：

```ts
const fights = new FightServer({ globalId: 1 });
const dispose = bindFightClient(upstreamClient, fights, 'upstream:game');
await upstreamClient.connectServer('ws://127.0.0.1:9000', dispose);
```

此绑定让IOClient接收上游的Catalog/Start/Input/Stop RPC，并把通知发回上游；一个绑定来源同一时刻拥有一场战斗。宿主需在断线或主动销毁连接时调用返回的 `dispose`。IOServer的普通断线由绑定函数自动清理；宿主主动关闭网络前调用 `stopNetworkBattles`，只回收该入口的战斗。`fights.close()` 才结束管理器内所有来源的战斗，程序退出时由入口分别关闭网络和战斗管理器。

fight表支持可选 `Top: number`（非负安全整数，0或省略关闭），当前361=3、362=5。按前N次正常攻方获胜的完成顺序保存首通录像到 `recordDir/top/f361_1.json` 等文件，不按玩家去重。失败、平局、超时、逃跑、取消和异常不占名额；达到上限后停止保存，重启不重置计数。Top独立于autoRecord：只开Top时仍收集广播，但不写普通录像。类接口为 `record.saveTop(limit, recordDir?)`，返回文件名或undefined。新增RPC TopList(fightId)、TopRecord(fightId,index)，分别查询与读取top子目录。

普通自动录像与首通录像均只保存攻方正常获胜的战斗；失败、平局、超时、逃跑、取消和异常结束均不自动保存，也不消耗文件序号。FightRecord.isWin()提供共用的录像获胜判断；save()仍是可显式调用的通用文件保存接口。
