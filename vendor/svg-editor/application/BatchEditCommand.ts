import { EditCommand } from './EditCommand.js';
import type { EditReceiver } from './EditReceiver.js';

/** Compose existing edit requests without invoking the top-level executor recursively. */
export class BatchEditCommand extends EditCommand {
  constructor(receiver: EditReceiver, private readonly label: string, private readonly steps: readonly EditCommand[]) {
    super(receiver);
    this.steps = [...steps];
  }

  override newExecution(): BatchEditCommand {
    return new BatchEditCommand(this.receiver, this.label, this.steps);
  }

  override execute(): string {
    return this.receiver.batch(this.state, this.label, this.steps);
  }
}
