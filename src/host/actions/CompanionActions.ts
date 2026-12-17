import type { ActionModules, Enqueue } from './ActionRouter.js';
import type { FocusService } from '../FocusService.js';
import type { RoomSceneService } from '../RoomSceneService.js';
import type { WhaleLifeService } from '../WhaleLifeService.js';
import type { ShanghaiWeatherService } from '../ShanghaiWeatherService.js';
import type { WhaleView } from '../../contracts.js';

interface CompanionPorts {
  focus: Pick<FocusService, 'act'>;
  scene: Pick<RoomSceneService, 'act'>;
  life: Pick<WhaleLifeService, 'configure' | 'summarize' | 'pin' | 'interrupt'>;
  weather: Pick<ShanghaiWeatherService, 'configure'>;
  idle(): void;
  markManual(): void;
  cancelReminder(): void;
  setStatus(status: WhaleView['status']): void;
}

/** Coordination policies belong here. Each domain service owns its own state machine. */
export function companionActions(queue: Enqueue, ports: CompanionPorts):
  Pick<ActionModules, 'focus' | 'scene' | 'life' | 'weather' | 'pet'> {
  const { focus, scene, life, weather } = ports;
  return {
    scene: action => queue(async () => {
      if (action.type !== 'scene.finish') {
        ports.markManual();
        await life.interrupt();
      }
      await scene.act(action);
    }, true),
    focus: action => queue(async () => {
      ports.idle();
      if (action.type === 'focus.start' || action.type === 'focus.resume') {
        ports.cancelReminder();
        ports.markManual();
        await life.interrupt('正在书桌共伴，小屋先安静一会儿。');
        await scene.act({ type: 'scene.stop' });
      }
      await focus.act(action);
    }),
    life: {
      'life.configure': a => queue(async () => { await life.configure(a.settings); }),
      'life.summarize': () => queue(async () => { await life.summarize(); }),
      'life.pin': a => queue(async () => { await life.pin(a.day, a.pinned); }),
    },
    weather: {
      'weather.configure': a => queue(async () => {
        if (!a.enabled) ports.cancelReminder();
        await weather.configure({ enabled: a.enabled, preset: a.preset });
      }),
    },
    pet: {
      pet: a => queue(() => {
        ports.setStatus(a.interaction === 'rest' ? 'resting' : 'done');
        return a.interaction === 'feed' ? '鲸团收下了一枚想象中的小鱼干。'
          : a.interaction === 'wave' ? '鲸团轻轻挥了挥鳍。' : '台灯还亮着，你忙你的。';
      }),
    },
  };
}
