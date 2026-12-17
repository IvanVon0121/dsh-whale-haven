import test from 'node:test';
import assert from 'node:assert/strict';
import { clientModule } from './client-loader.mjs';
const {createWeatherState,parseShanghaiForecast,weatherView}=await clientModule('export * from "./src/domain/Weather.ts";', {structuredClone});
const at = value => Date.parse(value);
function forecast(date,code){return parseShanghaiForecast({latitude:31.23,longitude:121.47,timezone:'Asia/Shanghai',utc_offset_seconds:28800,daily:{time:[date],weather_code:[code],temperature_2m_min:[1],temperature_2m_max:[8],precipitation_probability_max:[80]}},date,at('2026-12-07T09:00:00+08:00'));}
test('today and tomorrow have separate purposes even when their weather disagrees',()=>{
 const state=createWeatherState();state.forecasts=[forecast('2026-12-07',61),forecast('2026-12-08',75)];const before=JSON.stringify(state);
 const view=weatherView(state,at('2026-12-07T12:00:00+08:00'));
 assert.equal(view.activePreset,'rain');assert.equal(view.scenery.date,'2026-12-07');assert.equal(view.scenery.basis,'today-forecast');
 assert.equal(view.forecast.preset,'snow');assert.equal(view.forecast.date,'2026-12-08');assert.equal(view.stale,false);assert.match(view.reminders.join(' '),/下雪/);assert.equal(JSON.stringify(state),before);
});
test('Shanghai midnight changes scenery from the existing cache without claiming a new forecast or request',()=>{
 const state=createWeatherState();state.forecasts=[forecast('2026-12-07',61),forecast('2026-12-08',75)];
 assert.equal(weatherView(state,at('2026-12-07T23:59:59+08:00')).activePreset,'rain');
 const after=weatherView(state,at('2026-12-08T00:00:01+08:00'));assert.equal(after.activePreset,'snow');assert.equal(after.scenery.date,'2026-12-08');assert.equal(after.stale,true);assert.equal(after.reminders.length,0);
});
test('missing, old and tomorrow-only caches yield an explicitly decorative view',()=>{
 for(const dates of [[],[forecast('2026-12-06',75)],[forecast('2026-12-08',61)]]){
  const state=createWeatherState();state.forecasts=dates;const view=weatherView(state,at('2026-12-07T12:00:00+08:00'));
  assert.equal(view.scenery.basis,'decoration');assert.equal(view.scenery.date,undefined);assert.equal(view.activePreset,'cloudy');assert.match(view.scenery.label,/布景/);
 }
});
test('manual previews and disabled automatic scenery are separate from the dated reminder',()=>{
 const state=createWeatherState();state.forecasts=[forecast('2026-12-07',0),forecast('2026-12-08',61)];state.settings={enabled:false,preset:'auto'};
 const paused=weatherView(state,at('2026-12-07T12:00:00+08:00'));assert.equal(paused.scenery.basis,'paused');assert.equal(paused.activePreset,'cloudy');
 state.settings={enabled:false,preset:'snow'};const preview=weatherView(state,at('2026-12-07T12:00:00+08:00'));assert.equal(preview.scenery.basis,'preview');assert.equal(preview.activePreset,'snow');assert.equal(preview.forecast.preset,'rain');assert.equal(preview.reminders.length,0);
});
