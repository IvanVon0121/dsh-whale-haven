declare const __WHALE_VERSION__: string;
declare const __WHALE_LOCAL_ASSETS__: boolean;
export const BUILD_INFO={version:typeof __WHALE_VERSION__==='undefined'?'development':__WHALE_VERSION__,three:'0.187.0',localCharacterAssets:typeof __WHALE_LOCAL_ASSETS__!=='undefined'&&__WHALE_LOCAL_ASSETS__};
