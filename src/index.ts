import type { Context } from '@deepseek-ai/cordis';
import { WhaleHavenService, type WhaleConfig } from './host/WhaleHavenService.js';
export const name='dsh-whale-haven';
export const inject=['sessions'];
/** An independent companion; does not alter programming prompts or install tools into them. */
export async function apply(ctx:Context,config:WhaleConfig={}){await ctx.plugin(WhaleHavenService,config);}
export { WhaleHavenService };
export { WhaleEngine } from './host/WhaleEngine.js';
