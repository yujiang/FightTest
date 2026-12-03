import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { IOServer, IOClient, createSliceLogger } from '@mosnpm/litesocket';
import { FightClient, FightRecord, FightResultEnum, FIGHT_RECORD_VERSION } from '@mosnpm/tb';
import { FightServer } from '../server.ts';
import { bindFightServer } from '../network.ts';
import { runMud } from '../../../FightMud/src/client.ts';
import { FightMsgEnum, OK, FAILED } from '../../../FightShared/src/protocol.ts';
import { globalIdFor } from './fixtures.ts';

function fixture(): FightRecord {
  return new FightRecord({ version: FIGHT_RECORD_VERSION, fightId: 361, fid: 1, seed: 0, globalId: globalIdFor('pc'), map: [3, 3], messages: [[['start', 1]], [['end', 2, 1, false]]] });
}

// 普通自动录像与首通录像都仅保存正常胜利；跳过其他结果且不消耗后续胜利的文件序号。
test('普通自动录像只保存正常胜利，其他结束原因均不落盘', { timeout: 10000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'fight-win-record-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const server = new FightServer({ globalId: globalIdFor('pc'), recordDir: directory, logger: { error: () => {} } });
  t.after(() => server.close());
  server.tables.fight[361] = { ...server.tables.fight[361], autoRecord: true, Top: 2 };
  let wins = 0;
  for (const [index, outcome] of ['loss', 'draw', 'timeout', 'runaway', 'cancel', 'error', 'win', 'win'].entries()) {
    let complete!: () => void;
    const done = new Promise<void>(resolve => { complete = resolve; });
    assert.equal(server.startBattle({ id: 'win-record', notify: event => {
      if (event.type === 'finished') complete();
    } }, { fightId: 361, seed: index + 1 })[0], OK);
    const session = server.sessions.get('win-record')!;
    session.loop.run = async () => {
      session.loop.start();
      const result = outcome === 'loss' ? FightResultEnum.defend
        : outcome === 'draw' ? FightResultEnum.draw
        : outcome === 'timeout' ? FightResultEnum.outoftime : FightResultEnum.attack;
      session.fight.setWin(result);
      session.fight.canRunaway = () => outcome === 'runaway';
      session.loop.end();
      if (outcome === 'cancel') session.stopped = true;
      if (outcome === 'error') session.error = '模拟异常';
      return result;
    };
    await done;
    if (outcome === 'win') wins++;
    assert.equal(FightRecord.list(361, directory).length, wins, outcome);
    assert.equal(FightRecord.list(361, join(directory, 'top')).length, wins, outcome);
  }
  assert.equal(FightRecord.load(361, 1, directory).seed, 7);
  assert.equal(FightRecord.load(361, 2, directory).seed, 8);
});

// 序号按最大已有文件递增，重建存储实例仍不覆盖，数值排序且限制路径输入。
test('录像文件版本在首字段，重启及缺号后仍顺序保存', t => {
  const directory = mkdtempSync(join(tmpdir(), 'fight-record-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const recordDir = join(directory, 'record');
  assert.deepEqual(FightRecord.list(361, recordDir), []);
  for (let index = 1; index <= 12; index++) assert.equal(fixture().save(recordDir), `f361_${index}.json`);
  unlinkSync(join(recordDir, 'f361_2.json'));
  const restarted = FightRecord.load(361, 1, recordDir);
  assert.ok(restarted instanceof FightRecord);
  assert.equal(restarted.save(recordDir), 'f361_13.json');
  assert.deepEqual(FightRecord.list(361, recordDir).slice(-3), ['f361_11.json', 'f361_12.json', 'f361_13.json']);
  assert.match(readFileSync(join(recordDir, 'f361_1.json'), 'utf8'), /^\{"version":1,/);
  assert.deepEqual(FightRecord.load(361, 1, recordDir), fixture());
  assert.throws(() => FightRecord.load('../a', 1, recordDir));
  assert.throws(() => FightRecord.load(361, 0, recordDir));
  writeFileSync(join(recordDir, 'f361_1.json'), JSON.stringify({ ...fixture(), version: 2 }));
  assert.throws(() => FightRecord.load(361, 1, recordDir), /版本/);
});

// 各模式的真实战斗广播与落盘消息一致，回放后客户端的资源和结果与服务端一致。
test('三种模式自动录像包含完整广播且可以还原最终状态', { timeout: 20000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'fight-record-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const mode of ['pc', 'west', 'yanyu'] as const) {
    const server = new FightServer({ globalId: globalIdFor(mode), actionMs: 0, recordDir: directory, logger: { error: () => {} } });
    t.after(() => server.close());
    const batches: unknown[] = [];
    let complete!: () => void;
    const finished = new Promise<void>(resolve => { complete = resolve; });
    const started = server.startBattle({ id: mode, notify: event => {
      if (event.type === 'battle') batches.push(structuredClone(event.messages));
      if (event.type === 'finished') complete();
    } }, { fightId: 361, aside: 352, dside: 352 });
    assert.equal(started[0], OK);
    const session = server.sessions.get(mode)!;
    // 保留真实行动与广播，降低守方初始生命以构造稳定的攻方胜利。
    for (const unit of session.fight.getSide(1).units) unit.attr.point.hp = 1;
    await finished;
    assert.equal(session.fight.result, FightResultEnum.attack);
    const files = FightRecord.list(361, server.recordDir);
    const record = FightRecord.load(361, files.length, server.recordDir);
    assert.deepEqual(record.messages, batches);
    assert.equal(record.globalId, globalIdFor(mode));
    assert.equal(record.messages.at(-1)!.at(-1)![0], 'end');
    const view = new FightClient();
    for (const batch of record.messages) view.onMsg(batch);
    assert.equal(view.checkSame(session.fight), true);
  }
});

// 通过真实RPC获取文件，并在同一终端连续使用record与r播放，最后可正常退出大厅。
test('fightMud获取列表并先升级录像，再连续回放', { timeout: 10000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'fight-record-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const server = new FightServer({ globalId: globalIdFor('pc'), recordDir: directory });
  fixture().save(server.recordDir);
  const topRecord = fixture();
  topRecord.messages[1][0] = ['end', 0, 0, false];
  topRecord.saveTop(3, server.recordDir);
  const network = new IOServer('record-test', createSliceLogger());
  const stop = bindFightServer(network, server);
  assert.equal((await network.listen(0))[0], true);
  t.after(() => { stop(); network.close(); server.close(); });
  const address = network.io.wss.address();
  assert.ok(address && typeof address !== 'string');
  const url = `ws://127.0.0.1:${address.port}`;
  const client = new IOClient('record-test', createSliceLogger(), { checktimeout: true });
  t.after(() => client.destroy('test结束'));
  assert.equal((await client.connectServer(url))[0], true);
  assert.deepEqual(await client.asendCallback(FightMsgEnum.RecordList, 361), [OK, ['f361_1.json']]);
  assert.deepEqual(await client.asendCallback(FightMsgEnum.TopList, 361), [OK, ['f361_1.json']]);
  assert.equal((await client.asendCallback(FightMsgEnum.Record, 361, 99))[0], FAILED);
  let text = '';
  const output = new Writable({ write(chunk, _encoding, callback) { text += chunk; callback(); } });
  assert.equal(await runMud({ url, lineMs: 0, color: false }, Readable.from(['rlist 361\nrecord 361 1\nr 361 1\ntoplist 361\ntoprecord 361 1\nquit\n']), output), 0);
  assert.match(text, /f361_1.json/);
  assert.match(text, /播放录像 top\/f361_1.json/);
  assert.equal(text.match(/录像播放结束/g)?.length, 3);
});

// 关闭普通录像仍可保存首通，失败和异常不占位，超过上限后的胜利不会覆盖第一场。
test('首通独立于autoRecord，按正常获胜完成顺序保留前N场', { timeout: 10000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'fight-top-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const server = new FightServer({ globalId: globalIdFor('pc'), actionMs: 0, recordDir: directory, logger: { error: () => {} } });
  t.after(() => server.close());
  server.tables.fight[361] = { ...server.tables.fight[361], autoRecord: false, Top: 1 };
  for (const [index, outcome] of ['loss', 'error', 'win', 'win'].entries()) {
    let complete!: () => void;
    const done = new Promise<void>(resolve => { complete = resolve; });
    assert.equal(server.startBattle({ id: 'top', notify: event => {
      if (event.type === 'finished') complete();
    } }, { fightId: 361, aside: 352, dside: 352, seed: index + 1 })[0], OK);
    const session = server.sessions.get('top')!;
    session.fight.getSide(outcome === 'loss' ? 0 : 1).units.length = 0;
    if (outcome === 'error') session.error = '模拟宿主异常';
    await done;
    assert.equal(FightRecord.list(361, join(directory, 'top')).length, index < 2 ? 0 : 1);
  }
  assert.equal(FightRecord.load(361, 1, join(directory, 'top')).seed, 3);
  assert.deepEqual(FightRecord.list(361, directory), []);
});
