import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
import { IOServer, createSliceLogger } from '@mosnpm/litesocket';
import type { IOServerSocket } from '@mosnpm/litesocket';
import { runMud } from '../client.ts';
import { FightMsgEnum, OK } from '../../../FightShared/src/protocol.ts';

for (const auto of [false, true]) {
  // 同回合换单位、帮助和非法输入不重复显示；新回合与下一场战斗均重新显示，手动show独立生效。
  test(`每回合自动输出一次战况（auto=${auto}）`, { timeout: 10000 }, async t => {
    const globals = JSON.parse(readFileSync(new URL('../../resource/assets/json/fight_global_xls.json', import.meta.url), 'utf8')) as Record<string, { id: number }>;
    const globalId = Object.values(globals)[0].id;
    const network = new IOServer('round-state-test', createSliceLogger());
    t.after(() => network.close());
    let fid = 0;
    let inputs = 0;
    const sendRound = (socket: IOServerSocket, turn: number) => {
      socket.sendMsg(FightMsgEnum.Battle, fid, [['turn', turn], ['sort', [], []], ['sortNext', [], []]]);
    };
    const sendWindow = (socket: IOServerSocket, turn: number) => {
      socket.sendMsg(FightMsgEnum.Waiting, {
        fid, turn, requestId: inputs + 1, mode: 'pc',
        units: [{ uid: inputs + 1, name: '测试单位', skills: [], summons: [] }],
      });
    };
    network.onCallback(FightMsgEnum.Catalog, () => [OK, { globalId, mode: 'pc', fights: [], sides: [] }]);
    network.onCallback(FightMsgEnum.Start, socket => {
      fid++;
      inputs = 0;
      setImmediate(() => {
        socket.sendMsg(FightMsgEnum.Battle, fid, [['start', fid], ['side', 0, []], ['side', 1, []]]);
        sendRound(socket, 1);
        sendWindow(socket, 1);
      });
      return [OK, { fid, fightId: 361, aside: 1, dside: 2, seed: 0, mode: 'pc', map: [3, 3] }];
    });
    network.onCallback(FightMsgEnum.Input, socket => {
      inputs++;
      setImmediate(() => {
        if (inputs === 3) {
          socket.sendMsg(FightMsgEnum.Battle, fid, [['end', 2, 1, false]]);
          socket.sendMsg(FightMsgEnum.Finished, { fid, turn: 2, result: 2, cancelled: false });
        } else {
          if (inputs === 2) sendRound(socket, 2);
          // 同回合内额外同步行动条也不应重复输出战况。
          socket.sendMsg(FightMsgEnum.Battle, fid, [['sortNext', [], []]]);
          sendWindow(socket, inputs === 2 ? 2 : 1);
        }
      });
      return [OK];
    });
    assert.equal((await network.listen(0))[0], true);
    const address = network.io.wss.address();
    assert.ok(address && typeof address !== 'string');
    let text = '';
    const output = new Writable({ write(chunk, _encoding, callback) { text += chunk; callback(); } });
    const commands = auto ? 'f 361\nf 361\nquit\n' : 'f 361\nhelp\nbad-command\nshow\na\nskills\na\na\nf 361\na\na\na\nquit\n';
    assert.equal(await runMud({ url: `ws://127.0.0.1:${address.port}`, auto, lineMs: 1, color: false }, Readable.from([commands]), output), 0);
    assert.equal(text.match(/战况 第1回合/g)?.length, auto ? 2 : 3, text);
    assert.equal(text.match(/战况 第2回合/g)?.length, 2);
    assert.ok(text.indexOf('第 1 回合') < text.indexOf('战况 第1回合'));
  });
}
