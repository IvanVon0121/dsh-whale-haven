import { validateFocusState } from './Focus.js';
import { validateRoom } from './Room.js';
import { validateRoomSceneRecord } from './RoomSceneRecord.js';
import { validateUsageLedger } from './UsageLedger.js';
import { validateGreetingSettings, validateGreetingState, type GreetingSettings, type GreetingState } from './Scheduler.js';
import { validateLearningState } from './Learning.js';
import { validateWeatherState } from './Weather.js';
import { validateBookLibrary } from './BookLibrary.js';
import { validateLifeState } from './Life.js';

type ValidateRecord = (payload: unknown) => unknown;

/** Register independent records once. Only an exact, registered name is portable. */
const records = new Map<string, ValidateRecord>([
  ['room/state', validateRoom],
  ['room3d/state', validateRoomSceneRecord],
  ['usage/state', validateUsageLedger],
  ['greeting/settings', payload => validateGreetingSettings(payload as GreetingSettings)],
  ['greeting/state', payload => validateGreetingState(payload as GreetingState)],
  ['books/state', validateBookLibrary],
  ['learning/state', validateLearningState],
  ['weather/state', validateWeatherState],
  ['focus/state', validateFocusState],
  ['life/state', validateLifeState],
]);

// These need cross-document references and are checked by BackupManager after loading all entries.
const linked = /^(?:personality\/state|(?:branches|messages|summaries|checkpoints|facts)\/[a-zA-Z0-9_-]+|memory\/forgotten|app\/state)$/;
export const isBackupRecord = (name: string) => records.has(name) || linked.test(name);
export const validateIndependentRecord = (name: string, payload: unknown) => records.get(name)?.(payload);
