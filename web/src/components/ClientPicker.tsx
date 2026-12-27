import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { getClients } from "../lib/api";
import { useAsync } from "../lib/hooks";
import type { ClientRow } from "../lib/types";

// cliente escolhido fica na URL (?cliente=…), então dá para mandar o link de uma tela já filtrada
export function useClientParam(allowAll = false) {
  const [sp, setSp] = useSearchParams();
  const clients = useAsync(getClients, []);
  const list = (clients.data ?? []).filter((c) => c.active).sort((a, b) => a.name.localeCompare(b.name));
  const id = sp.get("cliente") ?? "";
  useEffect(() => {
    if (!allowAll && !id && list.length) { sp.set("cliente", list[0].id); setSp(sp, { replace: true }); }
  }, [allowAll, id, list.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (v: string) => { if (v) sp.set("cliente", v); else sp.delete("cliente"); setSp(sp, { replace: true }); };
  return { id, set, list, client: list.find((c) => c.id === id) ?? null, loading: clients.loading };
}

export function ClientPicker({ value, onChange, list, allowAll }: { value: string; onChange: (v: string) => void; list: ClientRow[]; allowAll?: boolean }) {
  return (
    <select className="select" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Cliente">
      {allowAll && <option value="">Todos os clientes</option>}
      {list.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
    </select>
  );
}
