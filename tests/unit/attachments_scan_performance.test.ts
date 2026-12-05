import { expect, it } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { SettingsStore } from '@/core/settings';
import { createMetadataCache } from '@/core/metadata';
import { scanAttachments } from '@/features/attachments/scanner';

it('measures cleanup of 10000 notes, 2000 attachments and five bases', async () => {
  const initial: Record<string, string> = {};
  for (let i = 0; i < 10000; i++) initial[`Notes/Note ${i}.md`] = `---\ntitle: Note ${i}\n---\n# Note ${i}\n\n![[assets/Image ${i % 1000}.png]]\n`;
  for (let i = 0; i < 2000; i++) initial[`assets/Image ${i}.png`] = 'synthetic image';
  for (let i = 0; i < 5; i++) initial[`Gallery ${i}.base`] = `filters: file.ext == "md"\nformulas:\n  link: file.asLink(if(title, title, file.name))\n  cover: 'image("assets/" + "Image ${i}.png")'\nviews:\n  - type: table\n    name: Notes\n`;
  const fs = new MemoryFS('Synthetic cleanup benchmark', initial);
  const vault = new Vault(fs);
  await vault.load();
  const settings = new SettingsStore(fs);
  const metadata = createMetadataCache(vault, settings);
  await metadata.start();
  try {
    const result = await scanAttachments({ vault, settings, metadata });
    console.log('Attachment benchmark', JSON.stringify({ notes: 10000, attachments: 2000, bases: 5, elapsedMs: result.elapsedMs, maxSliceMs: result.maxSliceMs, unused: result.unused.length }));
    expect(result.errors).toEqual([]);
    expect(result.unused).toHaveLength(1000);
  } finally { metadata.dispose(); vault.dispose(); await settings.flush(); }
}, 120000);
