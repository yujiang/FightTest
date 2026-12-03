import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { IOServer, IOClient, createSliceLogger } from '@mosnpm/litesocket';
import { setFightGlobalData } from '@mosnpm/tb';
import { FightServer } from '../server.ts';
import { bindFightServer } from '../network.ts';
import { runMud } from '../../../FightMud/src/client.ts';
import { parseMudArgs } from '../../../FightMud/src/config.ts';
import { FightMsgEnum, OK } from '../../../FightShared/src/protocol.ts';
import type { LoopMode, RenderRequest } from '../../../FightShared/src/protocol.ts';
import { globalIdFor } from './fixtures.ts';

async function until(predicate: () => unknown) {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return;
    await delay(10);
  }
  throw new Error('等待渲染确认超时');
}

async function host(t: TestContext, mode: LoopMode = 'pc') {
  const fights = new FightServer({ globalId: globalIdFor(mode), actionMs: 0 });
  const network = new IOServer('render-test', createSliceLogger());
  const stopBattles = bindFightServer(network, fights);
  t.after(() => { stopBattles(); network.close(); fights.close(); });
  assert.equal((await network.listen(0))[0], true);
  const address = network.io.wss.address();
  assert.ok(typeof address !== 'string');
  return { fights, url: `ws://127.0.0.1:${address.port}` };
}

// 服务端真实暂停在渲染屏障，错误来源、旧确认不能推进，退出和断线均释放等待。
test('等待客户端渲染确认才继续战斗，拒绝过期确认并清理暂停中的会话', { timeout: 10000 }, async t => {
  const { fights, url } = await host(t);
  const client = new IOClient('renderer', createSliceLogger(), { checktimeout: true, checkIntervalMs: 10 });
  const other = new IOClient('other', createSliceLogger(), { checktimeout: true, checkIntervalMs: 10 });
  t.after(() => { client.destroy('测试结束'); other.destroy('测试结束'); });
  const draws: RenderRequest[] = [];
  client.onMessage(FightMsgEnum.Draw, (request: RenderRequest) => { draws.push(request); });
  assert.equal((await client.connectServer(url))[0], true);
  assert.equal((await other.connectServer(url))[0], true);
  assert.equal((await client.asendCallback(FightMsgEnum.Start, { fightId: 361, aside: 352, dside: 358, waitRender: true }))[0], OK);
  await until(() => draws.length === 1);
  const session = [...fights.sessions.values()][0];
  const first = draws[0];
  const before = session.fight.getAllUnits().map(unit => unit.getHp());
  other.sendMsg(FightMsgEnum.Rendered, first);
  client.sendMsg(FightMsgEnum.Rendered, { ...first, renderId: first.renderId + 1 });
  await delay(60);
  assert.equal(draws.length, 1);
  assert.equal(session.drawing?.renderId, first.renderId);
  assert.deepEqual(session.fight.getAllUnits().map(unit => unit.getHp()), before);
  client.sendMsg(FightMsgEnum.Rendered, first);
  await until(() => draws.length >= 2);
  const second = draws[1];
  client.sendMsg(FightMsgEnum.Rendered, first);
  await delay(30);
  assert.equal(session.drawing?.renderId, second.renderId);
  assert.equal((await client.asendCallback(FightMsgEnum.Stop))[0], OK);
  await session.task;
  assert.equal(fights.sessions.size, 0);
  assert.equal(session.drawing, undefined);

  assert.equal((await client.asendCallback(FightMsgEnum.Start, { fightId: 361, waitRender: true }))[0], OK);
  await until(() => [...fights.sessions.values()].some(value => value.drawing));
  const paused = [...fights.sessions.values()][0];
  client.destroy('模拟渲染中断线');
  await until(() => fights.sessions.size === 0);
  await paused.task;
  assert.equal(paused.drawing, undefined);
});

// PC、西游、烟雨均由FightMud在描写播放完成后确认，整场结束能正常回到大厅。
test('三种循环均等待FightMud描写确认后推进并收尾', { timeout: 15000 }, async t => {
  assert.equal(parseMudArgs([]).values['line-ms'], '200');
  for (const mode of ['pc', 'west', 'yanyu'] as const) {
    await t.test(mode, async t => {
      const { fights, url } = await host(t, mode);
      setFightGlobalData({ maxTurn: 1 });
      const acknowledgements = t.mock.method(fights, 'rendered');
      let text = '';
      const times: number[] = [];
      const output = new Writable({ write(chunk, _encoding, callback) {
        const line = String(chunk);
        text += line;
        if (line.includes('点怒气')) times.push(performance.now());
        callback();
      } });
      assert.equal(await runMud({ url, auto: true, lineMs: 5, color: false }, Readable.from(['f 361\nquit\n']), output), 0);
      assert.ok(acknowledgements.mock.callCount() >= 2);
      assert.equal(fights.sessions.size, 0);
      assert.match(text, /战斗结束，共1回合/);
      assert.match(text, /已返回大厅/);
      for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 3);
    });
  }
});
