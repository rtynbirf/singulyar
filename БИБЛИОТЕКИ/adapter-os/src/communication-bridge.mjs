/* Adapter OS ↔ SNG-COMM bridge.
 * Uses the existing live AdapterRegistry; never fabricates READY from a manifest.
 * This bridge plans local representation/capture paths. It is not a network transport.
 */
import {
  перечислитьМаршруты,
  планироватьСообщение,
  авторизоватьМаршрут,
  исполнитьМаршрут
} from '../../ткань/маршруты.mjs';

export const COMM_ADAPTER_EDGES = Object.freeze({
  'output.tts': Object.freeze({from:'text',to:'speech'}),
  'output.vibration': Object.freeze({from:'text',to:'tactile'}),
  'output.braille': Object.freeze({from:'text',to:'braille'}),
  'input.browser-speech': Object.freeze({from:'speech',to:'text'}),
  'input.camera': Object.freeze({from:'camera',to:'image'}),
  'input.microphone': Object.freeze({from:'microphone',to:'audio'}),
  'input.ocr': Object.freeze({from:'image',to:'text'}),
  'input.whisper-local': Object.freeze({from:'audio',to:'text'}),
  'input.gaze': Object.freeze({from:'camera',to:'pointer'})
});

function privacyClass(value) {
  if (['local','device','local-if-used'].includes(value)) return 'local';
  if (value === 'trusted-edge' || value === 'cloud') return value;
  return 'UNKNOWN';
}
function readStatus(adapter) {
  try {
    const value = adapter && typeof adapter.status === 'function' ? adapter.status() : null;
    return value && typeof value === 'object' ? value : {state:'UNKNOWN',privacy:'UNKNOWN'};
  } catch {
    return {state:'UNKNOWN',privacy:'UNKNOWN'};
  }
}

export function createCommunicationBridge({registry,verifyAdapterTrust}={}) {
  if (!registry || typeof registry.get !== 'function') throw new TypeError('AdapterRegistry с методом get обязателен');
  if (typeof verifyAdapterTrust !== 'function') throw new TypeError('verifyAdapterTrust обязателен: членство в реестре само по себе не доказывает доверие');
  const trusted = (adapter,id) => { try { return !!adapter && verifyAdapterTrust(adapter,id) === true; } catch { return false; } };

  function snapshot() {
    const edges = [];
    const adapters = {};
    for (const [id, modality] of Object.entries(COMM_ADAPTER_EDGES)) {
      const adapter = registry.get(id);
      const status = readStatus(adapter);
      const state = typeof status.state === 'string' ? status.state : 'UNKNOWN';
      const privacy = privacyClass(status.privacy);
      const isTrusted = trusted(adapter,id);
      const available = !!adapter && state !== 'UNAVAILABLE';
      const runtime = {
        status: state,
        trustState: isTrusted ? 'bundled' : 'UNKNOWN',
        privacyClass: privacy,
        available,
        capabilityConfirmed: state === 'BROWSER_DEPENDENT' && !!adapter
      };
      adapters[id] = runtime;
      edges.push({
        id, ...modality, adapterId:id, status:state,
        trustState:runtime.trustState, privacyClass:privacy,
        available, languages:[], loses:[]
      });
    }
    return Object.freeze({edges:Object.freeze(edges),runtime:Object.freeze({adapters:Object.freeze(adapters)})});
  }

  function plan(input={}) {
    const current = snapshot();
    return перечислитьМаршруты({...input,edges:current.edges,runtime:current.runtime});
  }

  async function planMessage(input={}) {
    const current = snapshot();
    return планироватьСообщение({...input,edges:current.edges,runtime:current.runtime});
  }

  function getAdapterState(id) {
    const adapter = registry.get(id);
    const status = readStatus(adapter);
    const state = typeof status.state === 'string' ? status.state : 'UNKNOWN';
    return {
      status:state,
      trustState:trusted(adapter,id) ? 'bundled' : 'UNKNOWN',
      privacyClass:privacyClass(status.privacy),
      available:!!adapter && state !== 'UNAVAILABLE',
      capabilityConfirmed:state === 'BROWSER_DEPENDENT' && !!adapter
    };
  }

  async function authorize(route,context={}) {
    return авторизоватьМаршрут(route,{
      ...context,
      getAdapterState:async id=>getAdapterState(id)
    });
  }

  async function execute(route,context={},executor) {
    return исполнитьМаршрут(route,{
      ...context,
      getAdapterState:async id=>getAdapterState(id)
    },executor);
  }

  return Object.freeze({snapshot,plan,planMessage,authorize,execute,getAdapterState});
}
