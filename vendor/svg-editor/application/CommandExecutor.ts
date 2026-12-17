import type { Command } from './Command.js';
import { EditCommand } from './EditCommand.js';
import type { EditReceiver } from './EditReceiver.js';
import { History } from './History.js';

/** Invoker：编辑和历史迁移不可重入。异步命令完成前也不接受下一条命令。 */
export class CommandExecutor {
  private pending = false;
  private readonly executed = new WeakSet<EditCommand>();

  constructor(private readonly history = new History(), private readonly receiver?: EditReceiver) {}

  executeCommand(command: EditCommand): string;
  executeCommand(command: Command): string | Promise<string>;
  executeCommand(command: Command): string | Promise<string> {
    if (command instanceof EditCommand) return this.duringEdit(() => {
      // 每次新的编辑使用独立状态；redo 则直接重执行历史中的原实例。
      const execution = this.executed.has(command) ? command.newExecution() : command;
      if (this.receiver && !execution.targets(this.receiver)) throw new Error('edit command cannot span sessions');
      const result = execution.executeChecked();
      this.history.recordExecuted(execution);
      this.executed.add(execution);
      return result;
    });
    this.assertIdle();
    const result = command.execute();
    if (typeof result !== 'string') {
      this.pending = true;
      return Promise.resolve(result).then(message => {
        if (typeof message !== 'string') throw new Error('invalid command result: expected text');
        return message;
      }).finally(() => { this.pending = false; });
    }
    return result;
  }

  undo(): string {
    return this.duringEdit(() => {
      const command = this.history.peekUndo();
      const result = command.undo();
      this.history.recordUndone(command);
      return result;
    });
  }

  redo(): string {
    return this.duringEdit(() => {
      const command = this.history.peekRedo();
      const result = command.executeChecked();
      this.history.recordRedone(command);
      return result;
    });
  }

  /** A batch composes edits through the receiver and commits just once here. */
  private duringEdit(action: () => string): string {
    this.assertIdle();
    this.pending = true;
    try { return action(); }
    finally { this.pending = false; }
  }

  private assertIdle(): void {
    if (this.pending) throw new Error('command in progress. wait for it to finish and retry');
  }
}
