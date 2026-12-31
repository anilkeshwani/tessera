import { createSignal } from 'solid-js';
import type { NativeAgent } from '@/platform/agentNative';
import { PROVIDER_IDS } from './providers';
import type { AgentCliInfo, AgentProvider, ConsentStore } from './types';

/** What was found of each provider's program on this computer. */
export interface ProviderProbes {
  /** Reactive. Undefined until the first probe answers, and while `recheck` looks again. */
  info(provider: AgentProvider): AgentCliInfo | undefined;
  recheck(provider: AgentProvider): void;
  /** Looks for every provider that is not known to be installed. What is known stays until the answer. */
  findMissing(): void;
  /** Answers still on their way change nothing any more. */
  dispose(): void;
}

export function createProviderProbes(native: NativeAgent, consent: ConsentStore): ProviderProbes {
  const [infos, setInfos] = createSignal<Partial<Record<AgentProvider, AgentCliInfo>>>({});
  /** The probe of each provider that has no answer yet. A newer one takes its place, so an older answer changes nothing. */
  const pending = new Map<AgentProvider, object>();
  const setInfo = (provider: AgentProvider, info: AgentCliInfo | undefined) => setInfos((all) => ({ ...all, [provider]: info }));

  function probe(provider: AgentProvider): void {
    const mine = {};
    pending.set(provider, mine);
    const answer = (info: AgentCliInfo) => {
      if (pending.get(provider) !== mine) return;
      pending.delete(provider);
      setInfo(provider, info);
    };
    void native.probe(consent.consent().cliPaths[provider], provider).then(answer, (err) =>
      answer({ provider, found: false, git: false, sandbox: false, error: (err as Error).message }),
    );
  }

  return {
    info: (provider) => infos()[provider],
    recheck(provider) {
      setInfo(provider, undefined);
      probe(provider);
    },
    findMissing: () => PROVIDER_IDS.filter((p) => !pending.has(p) && !infos()[p]?.found).forEach(probe),
    dispose: () => pending.clear(),
  };
}
