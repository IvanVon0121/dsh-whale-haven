import type { Command } from './Command.js';
import type { EditReceiver } from './EditReceiver.js';
import { UndoState } from './UndoState.js';

/** 命令只绑定接收者和请求参数。旧状态由接收者填写，命令不解释它。 */
export abstract class EditCommand implements Command {
  protected readonly state = new UndoState();

  constructor(protected readonly receiver: EditReceiver) {}

  targets(receiver: EditReceiver): boolean { return this.receiver === receiver; }

  abstract execute(): string;

  /** The same commit boundary for a top-level request, redo and a composite step. */
  executeChecked(): string {
    return this.state.invoke(() => this.execute());
  }

  /** 重新绑定同一请求；构造新命令，不复制文档或已有撤销记录。 */
  abstract newExecution(): EditCommand;

  undo(): string {
    return this.receiver.undo(this.state);
  }
}
