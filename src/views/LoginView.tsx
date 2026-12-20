import { FileKey2, KeyRound, LogIn, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Button, Panel, Stitch } from '../components/ui';
import { useSession } from '../state/session';

/** Runtime sign-in for the AWS backend. Codes stay in this tab and are gone when it closes. */
export function LoginView() {
  const { signIn, actors, closeLogin } = useSession();
  const nav = useNavigate();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const submit = async (input: string) => {
    setBusy(true);
    setError(null);
    try {
      // The admin starts at the main hub; the admin page opens from the Demo button only.
      if ((await signIn(input)).some((a) => a.admin)) nav('/hub');
      setCode('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That didn’t work. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-[520px] py-4 sm:py-10">
      <Panel
        title={actors.length ? 'Add another person' : 'Sign in to Blankit'}
        action={
          actors.length > 0 && (
            <button onClick={closeLogin} className="grid size-9 place-items-center rounded-xl text-muted hover:bg-frost-50" aria-label="Close sign-in">
              <X className="size-5" />
            </button>
          )
        }
      >
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (code.trim()) submit(code);
          }}
        >
          <label htmlFor="login-code" className="text-[15px] font-semibold">
            Your demo code
          </label>
          <input
            id="login-code"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            aria-describedby="login-help"
            aria-invalid={!!error}
            className="h-12 rounded-xl bg-white px-3.5 text-[16px] ring-2 ring-frost-200 outline-none focus:ring-frost-400"
          />
          <p id="login-help" className="text-[14px] text-muted">
            The code decides who you are: a hub, a shelter or a volunteer. The admin code opens everything.
          </p>
          <Button type="submit" size="lg" icon={LogIn} busy={busy} disabled={!code.trim()}>
            Sign in
          </Button>
        </form>

        <div className="my-5 flex items-center gap-3 text-[14px] text-muted">
          <Stitch className="flex-1" /> or <Stitch className="flex-1" />
        </div>

        <input
          ref={file}
          type="file"
          accept=".json,application/json"
          className="sr-only"
          tabIndex={-1}
          aria-label="Demo codes file"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) submit(await f.text());
          }}
        />
        <Button variant="secondary" size="lg" className="w-full" icon={FileKey2} disabled={busy} onClick={() => file.current?.click()}>
          Open a codes file
        </Button>
        <p className="mt-2 text-[14px] text-muted">Signs in everyone in the file, so you can switch between people.</p>

        {error && (
          <p role="alert" className="mt-4 rounded-xl bg-berry-50 p-3.5 text-[14.5px] text-berry-700 ring-1 ring-berry-500/30">
            {error}
          </p>
        )}
        <p className="mt-5 flex items-start gap-2 text-[13.5px] text-muted">
          <KeyRound className="mt-0.5 size-4 shrink-0" aria-hidden /> Codes stay in this browser tab and are cleared when you close it.
        </p>
      </Panel>
    </div>
  );
}
