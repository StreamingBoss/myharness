import type { ModelConfiguration } from '../providers.js';

export interface ModelView {
  settings(): ModelConfiguration;
  status(message: string): void;
  render(state: Record<string, unknown>): void;
}
export interface ModelClient { call(action: string, payload?: Record<string, unknown>): Promise<unknown> }
/** UI controller: forwards actions and renders returned state; makes no harness decisions. */
export class ModelControls {
  constructor(private readonly client: ModelClient, private readonly view: ModelView) {}
  /** A new session with the connected model and the given budgets. */
  async newSession(): Promise<void> {
    const settings = this.view.settings(); this.view.status('Creating session…');
    await this.run('configureModelAndNewSession', settings as Record<string, unknown>);
  }
  /** A new session without contacting any model service, for when no model is connected. */
  async emptySession(): Promise<void> { this.view.status('Creating session…'); await this.run('newSession', {}); }
  /** The connected model with new budgets, in the same session: the next message records the change. */
  async apply(): Promise<void> { await this.run('configureModel', this.view.settings() as Record<string, unknown>); }
  async forget(): Promise<void> { await this.run('forgetApiKey', {}); }
  private async run(action: string, payload: Record<string, unknown>): Promise<void> {
    try {
      await this.client.call(action, payload);
      this.view.render(await this.client.call('bootstrap') as Record<string, unknown>);
      this.view.status('');
    } catch (error) { this.view.status(error instanceof Error ? error.message : String(error)); }
  }
}
