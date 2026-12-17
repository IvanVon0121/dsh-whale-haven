/** 单条编辑的局部撤销记录。没有文档副本，也不保存执行后状态。 */
export class UndoState {
  private readonly restorations: (() => void)[] = [];
  private message?: () => string;

  record(restore: () => void): void {
    this.restorations.push(restore);
  }

  /** A plugin can delegate a successful edit, then throw or return a non-text value.
   * Roll back that edit before an invoker can commit its history entry. */
  invoke(action: () => string): string {
    if (this.message) throw new Error('command already executed');
    try {
      const result = action();
      if (typeof result !== 'string') {
        void Promise.resolve(result).catch(() => undefined);
        throw new Error('edit command must return a synchronous string');
      }
      return result;
    } catch (error) {
      if (this.message) {
        this.restore();
        this.message = undefined;
      }
      throw error;
    }
  }

  run(action: () => string, message: () => string): string {
    if (this.message) throw new Error('command already executed');
    try {
      const result = action();
      this.message = message;
      return result;
    } catch (error) {
      this.restore();
      throw error;
    }
  }

  undo(): string {
    if (!this.message) throw new Error('command has not been executed');
    const message = this.message;
    this.restore();
    this.message = undefined;
    return message();
  }

  private restore(): void {
    for (let index = this.restorations.length - 1; index >= 0; index--) {
      this.restorations[index]!();
    }
    this.restorations.length = 0;
  }
}
