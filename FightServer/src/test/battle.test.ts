import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { PassThrough, Readable, Writable } from 'node:stream';
import { IOServer, IOClient, createSliceLogger } from '@mosnpm/litesocket';
import { FightClient, getFight, FightCmdEnum } from '@mosnpm/tb';
import { FightServer } from '../server.ts';
import { bindFightServer } from '../network.ts';
import { runMud } from '../../../FightMud/src/client.ts';
import { FightMsgEnum, OK, FAILED } from '../../../FightShared/src/protocol.ts';
import type { TestContext } from 'node:test';
import type { fightMsg } from '@mosnpm/tb';
import type { BattleFinished, InputWindow } from '../../../FightShared/src/protocol.ts';
import { globalIdFor } from './fixtures.ts';

async function host(t: TestContext, globalId = globalIdFor('pc')) {
  const server = new FightServer({ globalId, actionMs: 0 });
  const network = new IOServer('FightNetwork', createSliceLogger());
  const stopNetworkBattles = bindFightServer(network, server);
  assert.equal((await network.listen(0))[0], true);
  t.after(() => { stopNetworkBattles(); network.close(); server.close(); });
  const address = network.io.wss.address();
  assert.notEqual(typeof address, 'string');
  assert.ok(typeof address !== 'string');
  return { server, network, url: `ws://127.0.0.1:${address.port}` };
}
async function connect(t: TestContext, url: string) {
  const client = new IOClient('test', createSliceLogger(), { checktimeout: true, checkIntervalMs: 10 });
  t.after(() => client.destroy('test结束'));
  assert.equal((await client.connectServer(url))[0], true);
  return client;
}
async function until(predicate: () => unknown) {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return;
    await delay(10);
  }
  throw new Error('等待战斗事件超时');
}
function capture() {
  let text = '';
  return { output: new Writable({ write(chunk, _encoding, callback) { text += chunk; callback(); } }), text: () => text };
}

test('真实网络运行三个驱动，客户端增量状态与服务端一致', { timeout: 20000 }, async t => {
  for (const globalId of [globalIdFor('pc'), globalIdFor('west'), globalIdFor('yanyu')]) {
    await t.test(`global ${globalId}`, async t => {
      const { server, url } = await host(t, globalId);
      const client = await connect(t, url);
      const view = new FightClient();
      const failures: unknown[] = [];
      let finished!: BattleFinished;
      const tasks: { key: string; promise?: Promise<void> }[] = [];
      client.onMessage(FightMsgEnum.Battle, (fid: number, msgs: fightMsg[]) => {
        try {
          view.onMsg(msgs);
          if (msgs.some(msg => msg[0] === 'end')) {
            const session = [...server.sessions.values()].find(entry => entry.fight.fid === fid);
            if (session) view.checkSame(session.fight);
          }
        } catch (error) { failures.push(error); }
      });
      client.onMessage(FightMsgEnum.Waiting, (window: InputWindow) => {
        if (window.mode === 'yanyu') return;
        for (const unit of window.units) {
          // West 会多次通知尚未输入单位，按窗口与单位去重。
          const key = `${window.requestId}:${unit.uid}`;
          if (tasks.some(task => task.key === key)) continue;
          const task: { key: string; promise?: Promise<void> } = { key };
          tasks.push(task);
          task.promise = client.asendCallback(FightMsgEnum.Input, {
            fid: window.fid, requestId: window.requestId, turn: window.turn, uid: unit.uid,
            input: { cmd: FightCmdEnum.attack },
          }).then(([code, reason]) => { if (code !== OK) failures.push(new Error(String(reason))); });
        }
      });
      client.onMessage(FightMsgEnum.Finished, value => { finished = value; });
      const [code, started] = await client.asendCallback(FightMsgEnum.Start, { fightId: 361, seed: 0 });
      assert.equal(code, OK);
      const expected = getFight(started.fid);
      assert.ok(expected);
      await until(() => finished);
      await Promise.all(tasks.map(task => task.promise));
      assert.deepEqual(failures, []);
      assert.equal(finished.error, undefined);
      assert.notEqual(finished.result, -1);
      assert.equal(view.turn, finished.turn);
      assert.equal(view.result, finished.result);
      assert.equal(view.checkSame(expected), true);
      assert.equal(getFight(started.fid), undefined);
      assert.equal(server.sessions.size, 0);
    });
  }
});

test('拒绝越权、过期、内部字段和非法技能；断线回收战斗', { timeout: 10000 }, async t => {
  const { server, url } = await host(t);
  const owner = await connect(t, url);
  const other = await connect(t, url);
  let window!: InputWindow;
  owner.onMessage(FightMsgEnum.Waiting, (value: InputWindow) => { if (value.units.length) window = value; });
  const [code, started] = await owner.asendCallback(FightMsgEnum.Start, { fightId: 361 });
  assert.equal(code, OK);
  await until(() => window);
  const request = { fid: started.fid, requestId: window.requestId, turn: window.turn, uid: window.units[0].uid, input: { cmd: FightCmdEnum.attack } };
  assert.equal((await other.asendCallback(FightMsgEnum.Input, request))[0], FAILED);
  assert.equal((await owner.asendCallback(FightMsgEnum.Input, { ...request, requestId: -1 }))[0], FAILED);
  assert.equal((await owner.asendCallback(FightMsgEnum.Input, { ...request, uid: 999999 }))[0], FAILED);
  assert.equal((await owner.asendCallback(FightMsgEnum.Input, { ...request, input: { cmd: FightCmdEnum.attack, ignoreCostCD: true } }))[0], FAILED);
  assert.equal((await owner.asendCallback(FightMsgEnum.Input, { ...request, input: { cmd: FightCmdEnum.skill, skill: 999999 } }))[0], FAILED);
  assert.equal((await owner.asendCallback(FightMsgEnum.Start, { fightId: 361 }))[0], FAILED);
  owner.destroy('模拟断线');
  await until(() => server.sessions.size === 0);
  assert.equal(getFight(started.fid), undefined);
  assert.equal((await other.asendCallback(FightMsgEnum.Start, { fightId: 999999 }))[0], FAILED);
  assert.equal((await other.asendCallback(FightMsgEnum.Start, { fightId: 361, aside: 351, dside: 353 }))[0], FAILED);
  assert.equal((await other.asendCallback(FightMsgEnum.Start, { fightId: 361 }))[0], OK);
  assert.equal((await other.asendCallback(FightMsgEnum.Stop))[0], OK);
  assert.equal(server.sessions.size, 0);
});

test('FightMud管道输入：查询、非法输入重试、防御、普攻直至结束', { timeout: 15000 }, async t => {
  const { url } = await host(t);
  const captured = capture();
  const input = Readable.from(['fight 361\nshow\nskills\nsummons\nbad-command\ns 999999\nd\n' + 'a\n'.repeat(200)]);
  assert.equal(await runMud({ url, lineMs: 0, color: false }, input, captured.output), 0);
  const text = captured.text();
  assert.match(text, /山贼刀手 ->/);
  assert.doesNotMatch(text, /本回合行动条|下回合行动条/);
  assert.doesNotMatch(text, /点怒气|当前怒气|剩余怒气/);
  assert.match(text, /备用宠物/);
  assert.match(text, /未知指令/);
  assert.match(text, /指令未通过/);
  assert.match(text, /防御/);
  assert.match(text, /战斗结束，共\d+回合/);
});

test('FightMud自动模式、配置列表和输入结束退出', { timeout: 15000 }, async t => {
  const { server, url } = await host(t);
  const captured = capture();
  assert.equal(await runMud({ url, list: true, lineMs: 0 }, undefined, captured.output), 0);
  assert.match(captured.text(), /战斗 361 切磋/);
  assert.equal(await runMud({ url, auto: true, lineMs: 0, color: false }, Readable.from(['fight 361\n']), captured.output), 0);
  assert.match(captured.text(), /战斗结束，共\d+回合/);
  assert.equal(await runMud({ url, lineMs: 0 }, Readable.from([]), captured.output), 0);
  await until(() => server.sessions.size === 0);
  assert.match(captured.text(), /已退出 FightMud/);
});

test('FightMud连接后等待fight指令，非法战斗可重试，结束后同连接再战', { timeout: 15000 }, async t => {
  const { server, network, url } = await host(t);
  let connections = 0;
  network.io.onClient('client-connect', () => { connections++; });
  const input = new PassThrough();
  const captured = capture();
  const running = runMud({ url, auto: true, lineMs: 0, color: false }, input, captured.output);
  t.after(() => input.destroy());
  await until(() => captured.text().includes('FightMud > '));
  assert.equal(server.sessions.size, 0);
  assert.equal(connections, 1);
  input.write('list\nfight 999999\n');
  await until(() => captured.text().includes('未知 fight：999999'));
  assert.match(captured.text(), /战斗 361 切磋/);
  assert.equal(server.sessions.size, 0);
  input.write('fight 361\n');
  await until(() => captured.text().includes('已返回大厅'));
  assert.equal(server.sessions.size, 0);
  input.write('fight 361 354 352 123\n');
  await until(() => (captured.text().match(/已返回大厅/g) ?? []).length === 2);
  assert.equal(connections, 1);
  assert.equal(server.sessions.size, 0);
  assert.match(captured.text(), /seed=123/);
  input.end('quit\n');
  assert.equal(await running, 0);
});

test('FightMud主动离开战斗后可再次发起，quit清理当前战斗', { timeout: 10000 }, async t => {
  const { server, url } = await host(t);
  const captured = capture();
  const input = Readable.from(['fight 361\nleave\nfight 361\nquit\n']);
  assert.equal(await runMud({ url, lineMs: 0, color: false }, input, captured.output), 0);
  assert.equal(server.sessions.size, 0);
  assert.equal((captured.text().match(/队伍354 vs 352/g) ?? []).length, 2);
  assert.match(captured.text(), /已返回大厅/);
  assert.match(captured.text(), /已退出本场战斗/);
});

test('两条连接的战斗隔离，停止其中一场不影响另一场', { timeout: 10000 }, async t => {
  const { server, url } = await host(t);
  const a = await connect(t, url);
  const b = await connect(t, url);
  let wa!: InputWindow, wb!: InputWindow;
  a.onMessage(FightMsgEnum.Waiting, (value: InputWindow) => { if (value.units.length) wa = value; });
  b.onMessage(FightMsgEnum.Waiting, (value: InputWindow) => { if (value.units.length) wb = value; });
  const [ra, rb] = await Promise.all([
    a.asendCallback(FightMsgEnum.Start, { fightId: 361, seed: 1 }),
    b.asendCallback(FightMsgEnum.Start, { fightId: 361, seed: 2 }),
  ]);
  assert.equal(ra[0], OK);
  assert.equal(rb[0], OK);
  assert.notEqual(ra[1].fid, rb[1].fid);
  await until(() => wa && wb);
  assert.equal(server.sessions.size, 2);
  await a.asendCallback(FightMsgEnum.Stop);
  assert.equal(server.sessions.size, 1);
  assert.ok(getFight(rb[1].fid));
  assert.equal((await b.asendCallback(FightMsgEnum.Input, {
    fid: wb.fid, requestId: wb.requestId, turn: wb.turn, uid: wb.units[0].uid,
    input: { cmd: FightCmdEnum.skill, skill: 101 },
  }))[0], OK);
  await b.asendCallback(FightMsgEnum.Stop);
});

test('烟雨通过网络释放即时技能并广播技能行动', { timeout: 10000 }, async t => {
  const { server, url } = await host(t, globalIdFor('yanyu'));
  server.actionMs = 10;
  const client = await connect(t, url);
  let window!: InputWindow;
  let instantActor!: fightMsg;
  client.onMessage(FightMsgEnum.Waiting, (value: InputWindow) => { if (value.units.length) window = value; });
  client.onMessage(FightMsgEnum.Battle, (_fid: number, msgs: fightMsg[]) => {
    const actor = msgs.find(msg => msg[0] === 'actor' && msg[3] === 'skill');
    if (actor) instantActor ||= actor;
  });
  assert.equal((await client.asendCallback(FightMsgEnum.Start, { fightId: 361 }))[0], OK);
  await until(() => window);
  const unit = window.units.find(unit => unit.skills.some(skill => skill.id === 101));
  assert.ok(unit);
  const [code, reason] = await client.asendCallback(FightMsgEnum.Input, {
    fid: window.fid, requestId: window.requestId, turn: window.turn, uid: unit.uid,
    input: { cmd: FightCmdEnum.skill, skill: 101 },
  });
  assert.equal(code, OK, reason);
  await until(() => instantActor);
  assert.equal(instantActor[1], unit.uid);
  await client.asendCallback(FightMsgEnum.Stop);
});
