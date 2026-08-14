import { FormEvent } from 'react';
import { setApiKey } from '../api';

export function KeyScreen({ onUnlock, onForget }: { onUnlock(): void; onForget(): void }) {
  return <main className="auth-screen"><form onSubmit={(e) => { e.preventDefault(); const data = new FormData(e.currentTarget); setApiKey(String(data.get('key') ?? '')); onUnlock(); }}><span className="eyebrow">Protected console</span><h1>Memory API key</h1><p>The server requires a bearer key. It stays in this tab's session storage.</p><label>API key<input name="key" type="password" autoFocus required autoComplete="off" /></label><button>Unlock console</button><button type="button" className="quiet" onClick={() => { setApiKey(''); onForget(); }}>Forget & retry</button></form></main>;
}