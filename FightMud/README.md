# FightMud

通过 LiteSocket 连接 FightServer，发起战斗，使用 tb 的 FightClient 保存增量状态，使用 FightMud 描写战斗过程。需要 Node.js 22.18+，沿用现有 `resource` 资源链接。

先在 FightServer 目录执行 `pnpm start`，再在本目录执行：

```powershell
pnpm start
```

连接成功后停留在大厅，不会自动创建战斗：

```text
FightMud > list
FightMud > fight 361
```

`list` 查看战斗和队伍配置；`fight 战斗ID [攻方队伍ID] [守方队伍ID] [seed]` 发起战斗，例如 `fight 361 351 352 123`。省略队伍时使用fight表默认值。无效ID或参数会提示错误并留在大厅，可重新输入。

`f` 是 `fight` 的简写，例如 `f 351` 等价于 `fight 351`，队伍和种子参数也完全一致。

`loadplayer 123` 或简写 `lp 123` 将本次连接后续战斗的默认攻方队伍设为123（side表ID，可用list查询）。例如接着输入 `fight 361`，其攻方使用123；显式输入 `fight 361 354` 则仅本场使用354，之后仍默认123。再次执行lp可切换，未知队伍不会修改原设置，重启客户端后恢复使用fight表默认值。

进入战斗后，每回合开始、行动条同步后自动显示一次战况；轮到可控单位时显示技能与输入提示，同回合内多次输入或输错指令不重复展示战况。自动战斗和录像回放也按回合显示，`show` 仍可随时查看：

战况使用ASCII阵地图：上方居中显示回合，左右并排显示本回合和下回合行动条，中间左右分阵营。默认双方各3×3，服务端提供尺寸时按实际地图绘制；当前资源为5×5时不会把单位挤进九宫格。逻辑站位 `pos=y*nx+x` 中，y是前后排，显示时将前排放在中线两侧，右方横向队列反向以保持对位。空位保留位置编号；`>`标记当前行动者，死亡单位带`[死亡]`。HP条红色、MP条蓝色，`--no-color`下使用`#`和`.`表示比例。中文名称按终端列宽对齐，超长名称以`~`截断，Buff名称在阵地图下列出。输入 `show` 可随时重新查看。

```text
show           查看双方生命、法力、Buff和行动条
skills         查看可控单位的技能ID、费用和CD
summons        查看当前主人的备用宠物
a              普攻，省略目标时自动选择；回车同样有效
a 4            普攻运行UID为4的单位
s 101 4        对UID为4的单位使用技能101
d              防御
p 2            保护队友UID=2
r              逃跑（战斗配置需允许）
summon 322     召唤备用宠物配置322
dismiss 2      移除宠物UID=2
q              重复该单位上次成功提交的指令
help           查看帮助
leave          退出本场战斗，返回大厅
quit           结束当前战斗并退出
```

技能ID、宠物配置ID与运行UID不同，运行UID以本场输出为准。无效输入会显示原因并允许重试；仅成功提交的行动推进战斗。西游模式逐个输入本轮玩家及宠物指令后统一行动，默认30秒输入超时由tb处理。烟雨模式自动普攻，即时技能加施放者UID前缀，例如 `1 s 101 4`，`1 q`重复该单位上次技能。

西游模式的输入提示带倒计时，例如 `[剩余 25 秒] 刀客 #1 指令 >`，每秒自动刷新并保留正在输入的文字。倒计时从服务端本轮开始收指令时计时，时间由 `fight_global.waitInputSec` 决定；提交玩家或宠物指令不会重置。收齐指令、超时、战斗结束或断线时清除；超时后旧提示自动关闭。非交互输出以逐行消息显示剩余秒数。

更多启动方式：

端口参数支持三种等价写法，默认连接本机：

```powershell
node src/index.ts -p 100
node src/index.ts -port 100
node src/index.ts --port 100
```

省略时连接 `ws://127.0.0.1:8080`；与 `--url` 同时指定时只覆盖URL的端口，保留协议、主机和路径。

```powershell
# 列出服务端的战斗和队伍配置，不创建战斗
pnpm start --list

# 进入大厅后输入fight指令，战斗中玩家也自动普攻
pnpm start --auto --line-ms 0 --no-color

# 连接另一服务端，读取指定JSON资源
pnpm start --url ws://127.0.0.1:8081 --data ./resource/assets/json
```

`--line-ms` 默认200，即每200ms显示一行描写；设为0可快速测试。FightMud在开战时启用渲染确认：收到服务端Draw通知后，等当前描写队列全部播放完才发送Rendered，服务端收到确认后继续循环；最后一批结束描写也会等待确认。西游每轮收指令前先等待之前的描写播完，再开始读秒。`--auto` 同样先等待 `fight` 指令。战斗正常结束或输入 `leave` 后返回大厅，保持连接，可继续输入 `fight` 开始下一场。Ctrl+C、quit或管道输入结束都会退出并由服务端回收战斗和渲染等待。两端和 `../FightShared` 保留当前目录关系，使用相同的共享资源。

战况和资源增减描写均向下取整显示，例如内部怒气12.180000000000001显示12，增加1.14点显示增加1点；计算、消息和客户端状态继续保留原始小数，JP的0.5等小额增量可以正常累积。未下发SP/JP时隐藏对应栏，已定义的0/0仍显示。

在本目录执行 `pnpm test` 验证指令解析；完整网络和终端流程测试在FightServer目录执行 `pnpm test`。

源码和测试全部使用 TypeScript。启动使用 Node.js 原生 TypeScript 类型擦除，不生成 JavaScript 文件；执行 `pnpm typecheck` 进行严格类型检查，`pnpm test` 会先检查类型再运行测试。

TypeScript 源码统一位于 `src/`，入口为 `src/index.ts`，测试位于 `src/test/`，共享协议为 `../FightShared/src/protocol.ts`。`resource` 链接、`.env` 和项目配置仍位于项目根目录。

阅读交互流程时，从 `client.ts` 的 `runMud` 进入 `MudClient.run`，依次查看 `connect`、`runLobby` 和 `runBattle`。战斗中由 `readBattleAction` 读取输入、`handleBattleQuery` 处理查询、`parseBattleAction` 解析行动、`submitAction` 提交服务端，结束后 `finishBattle` 返回大厅，退出时 `close` 统一清理。`terminal.ts` 负责readline及提示行，`state.ts` 负责战况文本，`countdown.ts` 负责倒计时。
# 录像回放

大厅输入 `rlist 361`，按序号列出服务端 `./record` 下的 `f361_1.json`、`f361_2.json` 等文件。
输入 `record 361 1` 或简写 `r 361 1` 播放第一份录像；这里的361是fight表ID，1是文件序号。

客户端获取文件后先调用 `FightRecord.upgrade()` 校验协议版本，再按原广播批次播放。文件首字段为 `version`，不改变战斗消息；当前版本为1，未知版本会报错。播放使用原地图和全局配置，保留逐行描写间隔，不需要输入战斗指令，结束后回到大厅。战斗内的 `r` 仍表示逃跑。

首通录像：`toplist 351` 列出 `./record/top/f351_1.json`、`f351_2.json` 等文件，`toprecord 351 1` 播放对应首通录像。回放同样先调用FightRecord.upgrade。fight表Top决定最多保存多少次正常攻方获胜；当前361=3、362=5，名额按通关场次计算，不按玩家去重。

普通自动录像与首通录像均只保存攻方正常获胜的战斗；失败、平局、超时、逃跑、取消和异常结束均不自动保存，也不消耗文件序号。FightRecord.isWin()提供共用的录像获胜判断；save()仍是可显式调用的通用文件保存接口。
