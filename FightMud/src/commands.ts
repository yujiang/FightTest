import { FightCmdEnum } from '@mosnpm/tb';
import { integer } from '../../FightShared/src/protocol.ts';
import type { InputCommand, StartOptions } from '../../FightShared/src/protocol.ts';

export const lobbyHelp = `大厅指令：fight 战斗ID [攻方队伍ID] [守方队伍ID] [seed] 进入战斗
          f 是fight的简写，例如 f 351 = fight 351
          list 查看战斗和队伍配置 | help 查看帮助 | quit 退出连接
例如：fight 361`;

export function isFightCommand(command: string): boolean {
  return command === 'fight' || command === 'f';
}

export function parseFightCommand(line: string): StartOptions {
  const [command, ...args] = line.trim().toLowerCase().split(/\s+/);
  if (!isFightCommand(command) || args.length < 1 || args.length > 4) {
    throw new Error('用法：fight 战斗ID [攻方队伍ID] [守方队伍ID] [seed]');
  }
  return {
    fightId: integer(args[0], '战斗ID'),
    aside: args[1] === undefined ? undefined : integer(args[1], '攻方队伍ID'),
    dside: args[2] === undefined ? undefined : integer(args[2], '守方队伍ID'),
    seed: integer(args[3] ?? 0, 'seed', true),
  };
}

export const help = `指令：a [目标UID] 普攻（回车同样有效） | s 技能ID [目标UID]
      d 防御 | p 目标UID 保护 | r 逃跑
      summon 宠物配置ID | dismiss 宠物UID | q 重复上次指令
      show 战况 | skills 技能/费用/CD | summons 备用宠物 | help
      leave 退出本场并返回大厅 | quit 退出连接
目标使用运行UID，省略时自动选择。烟雨技能需加单位UID，如：1 s 101 4。`;

export function parseCommand(line: string): InputCommand {
  const [command, ...args] = line.trim().toLowerCase().split(/\s+/);
  const input: InputCommand = { cmd: FightCmdEnum.attack };
  const noArgs: Record<string, number> = { d: FightCmdEnum.defend, defend: FightCmdEnum.defend, 防御: FightCmdEnum.defend, r: FightCmdEnum.runaway, runaway: FightCmdEnum.runaway, 逃跑: FightCmdEnum.runaway };
  if (['', 'a', 'attack', '攻击'].includes(command)) {
    if (args.length > 1) throw new Error('用法：a [目标UID]');
    input.cmd = FightCmdEnum.attack;
    if (args.length) input.target = integer(args[0], '目标UID');
  } else if (['s', 'skill', '技能'].includes(command)) {
    if (args.length < 1 || args.length > 2) throw new Error('用法：s 技能ID [目标UID]');
    input.cmd = FightCmdEnum.skill;
    input.skill = integer(args[0], '技能ID');
    if (args.length === 2) input.target = integer(args[1], '目标UID');
  } else if (Object.hasOwn(noArgs, command)) {
    if (args.length) throw new Error('此指令不需要参数');
    input.cmd = noArgs[command];
  } else {
    const targets: Record<string, number> = { p: FightCmdEnum.protect, protect: FightCmdEnum.protect, 保护: FightCmdEnum.protect, summon: FightCmdEnum.summon, 召唤: FightCmdEnum.summon, dismiss: FightCmdEnum.dismiss, 移除: FightCmdEnum.dismiss };
    if (!Object.hasOwn(targets, command)) throw new Error('未知指令，输入help查看帮助');
    if (args.length !== 1) throw new Error('此指令需要一个目标编号');
    input.cmd = targets[command];
    input[input.cmd === FightCmdEnum.summon ? 'summon' : 'target'] = integer(args[0], '目标编号');
  }
  return input;
}
