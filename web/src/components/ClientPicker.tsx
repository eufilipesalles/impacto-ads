import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { getClients } from "../lib/api";
import { useAsync } from "../lib/hooks";
import type { ClientRow } from "../lib/types";

// cliente escolhido no seletor do canto inferior esquerdo: fica na URL (?cliente=…) e é lembrado entre visitas
export const CLIENT_KEY = "impacto.cliente";
export const storedClient = () => { try { return localStorage.getItem(CLIENT_KEY) ?? ""; } catch { return ""; } };
export const storeClient = (id: string) => { try { if (id) localStorage.setItem(CLIENT_KEY, id); else localStorage.removeItem(CLIENT_KEY); } catch { /* sem armazenamento */ } };

export function useClientParam(allowAll = false) {
  const [sp, setSp] = useSearchParams();
  const clients = useAsync(getClients, []);
  const list = (clients.data ?? []).filter((c) => c.active).sort((a, b) => a.name.localeCompare(b.name));
  const id = sp.get("cliente") ?? "";
  useEffect(() => {
    if (id || !list.length) return;
    const saved = storedClient();
    const pick = list.find((c) => c.id === saved)?.id ?? (allowAll ? "" : list[0].id);
    if (pick) { sp.set("cliente", pick); setSp(sp, { replace: true }); }
  }, [allowAll, id, list.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (v: string) => { storeClient(v); if (v) sp.set("cliente", v); else sp.delete("cliente"); setSp(sp, { replace: true }); };
  return { id, set, list, client: list.find((c) => c.id === id) ?? null, loading: clients.loading };
}

// a escolha agora é feita só no seletor global do menu; mantido para não quebrar telas antigas
export function ClientPicker(_props: { value: string; onChange: (v: string) => void; list: ClientRow[]; allowAll?: boolean }) {
  return null;
}
