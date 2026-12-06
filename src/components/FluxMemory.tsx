import { useState } from "react";
import { api, type FluxStatus } from "../api";

const SIZES = [4, 8, 16, 32, 64] as const;
const KIND: Record<string, string> = { nvme: "SSD NVMe", ssd: "SSD", hdd: "HD", usb: "USB", desconhecido: "tipo desconhecido" };
const TIER = { ram: ["ok-text", "cabe na RAM"], unificada: ["warn-text", "cabe só com a memória unificada"], nao_cabe: ["error-text", "não cabe"] } as const;

/** Swap (arquivo de paginação) e memória unificada do Zenith Flux. Mexer no swap pede administrador e reinício, e só roda depois de confirmar aqui. */
export function FluxMemory({ st, model, profile, onChange, onMsg }: { st: FluxStatus; model: string; profile: string; onChange: () => void; onMsg: (m: { ok: boolean; text: string }) => void }) {
  const mem = st.memory;
  const cfg = st.memoryConfig;
  const [confirm, setConfirm] = useState<"apply" | "auto" | null>(null);
  const [busy, setBusy] = useState(false);
  const plan = st.models.find((m) => m.name === model)?.plans[profile];

  async function run(fn: () => Promise<string>) {
    setBusy(true);
    try {
      onMsg({ ok: true, text: await fn() });
    } catch (e) {
      onMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
      setConfirm(null);
      onChange();
    }
  }

  const kind = mem?.swap.driveKind ?? "desconhecido";
  const goodDisk = kind === "nvme";
  const wanted = cfg.swapGb;
  const needFree = wanted + 10;
  const noRoom = mem?.swap.freeGb != null && wanted > 0 && mem.swap.freeGb < needFree;
  const canApply = !!mem?.swap.canApply && wanted > 0 && kind !== "usb" && !noRoom;
  const vramLine = mem && mem.gpus.length ? mem.gpus.map((g) => `${g.name}: ${g.memGb} GB ${g.integrated ? "(integrada: usa a própria RAM, não soma)" : "(dedicada, soma)"}`).join(" · ") : mem ? "nenhuma placa listada (instale o motor Vulkan para detectar)" : "lendo as placas…";

  return (
    <div className="flux-memory">
      <h4>Swap (memória de reserva no disco)</h4>
      <div className="banner warn" role="note">
        Recomendação: faça o swap em um <strong>SSD NVMe</strong>. {goodDisk ? "O disco do swap deste computador é NVMe." : mem ? `O disco do swap deste computador é ${KIND[kind]}${kind === "hdd" || kind === "usb" ? ": muito lento para isso, e o Windows nem aceita arquivo de paginação em USB." : ", não NVMe: tende a ser mais lento."}` : "Lendo o disco…"} Swap vive no disco e é muito mais lento que RAM. Ele evita falhas por falta de memória; <strong>não deixa o modelo rápido</strong>. Ele também causa muita escrita, o que gasta o SSD.
      </div>
      <div className="seg" role="group" aria-label="Tamanho do swap">
        {SIZES.map((n) => (
          <button key={n} className={`btn sm ${wanted === n ? "primary" : ""}`} aria-pressed={wanted === n} disabled={busy} onClick={() => void run(async () => { await api.fluxMemory({ swapGb: wanted === n ? 0 : n }); return wanted === n ? "Swap desmarcado." : `Swap de ${n} GB escolhido. Falta aplicar.`; })}>{n} GB</button>
        ))}
      </div>
      {mem && (
        <p className="muted small">
          Agora: {mem.swap.files.length ? mem.swap.files.map((f) => `${f.path} ${f.allocatedGb} GB (usado ${f.usedGb} GB)`).join(", ") : "sem arquivo de swap ativo"}
          {mem.swap.drive ? ` · unidade ${mem.swap.drive}: ${KIND[kind]}${mem.swap.freeGb != null ? `, ${mem.swap.freeGb} GB livres` : ""}` : ""}
          {mem.swap.automatic ? " · tamanho gerenciado pelo Windows" : mem.swap.configuredGb != null ? ` · configurado: ${mem.swap.configuredGb} GB${Math.abs(mem.swap.configuredGb - mem.swap.totalGb) > 0.6 ? " (vale depois de reiniciar)" : ""}` : ""}
        </p>
      )}
      {noRoom && <p className="error-text small">A unidade tem {mem?.swap.freeGb} GB livres; para {wanted} GB de swap é preciso deixar pelo menos {needFree} GB.</p>}
      {mem && !mem.swap.canApply && <p className="hint">Aplicar o swap pelo Zenith só existe no Windows. Nos outros sistemas, configure pelo sistema; o Zenith só mostra o que existe.</p>}
      <div className="actions">
        {confirm === "apply" ? (
          <>
            <span className="small">O Windows vai pedir permissão de administrador, trocar o swap para {wanted} GB fixos em {mem?.swap.drive}: e <strong>pedir reinício</strong> para valer. Continuar?</span>
            <button className="btn primary sm" disabled={busy} onClick={() => void run(async () => { const r = await api.fluxSwap(wanted); return r.matches ? `Swap de ${wanted} GB configurado${r.rebootRequired ? ". Reinicie o computador para ele valer." : "."}` : "A configuração não foi gravada (a permissão foi negada ou falhou)."; })}>Sim, aplicar</button>
            <button className="btn sm" disabled={busy} onClick={() => setConfirm(null)}>Cancelar</button>
          </>
        ) : confirm === "auto" ? (
          <>
            <span className="small">O Windows volta a escolher o tamanho do swap sozinho (pede permissão de administrador e reinício). Continuar?</span>
            <button className="btn primary sm" disabled={busy} onClick={() => void run(async () => { await api.fluxSwapAuto(); return "Swap devolvido ao Windows. Reinicie o computador para valer."; })}>Sim, devolver</button>
            <button className="btn sm" disabled={busy} onClick={() => setConfirm(null)}>Cancelar</button>
          </>
        ) : (
          <>
            <button className="btn sm" disabled={busy || !canApply} onClick={() => setConfirm("apply")}>{wanted ? `Aplicar swap de ${wanted} GB` : "Escolha um tamanho para aplicar"}</button>
            {mem?.swap.canApply && !mem.swap.automatic && <button className="btn sm" disabled={busy} onClick={() => setConfirm("auto")}>Deixar o Windows gerenciar</button>}
          </>
        )}
      </div>

      <h4>Memória unificada</h4>
      <label className="check">
        <input type="checkbox" checked={cfg.unified} disabled={busy} onChange={(e) => void run(async () => { await api.fluxMemory({ unified: e.target.checked }); return e.target.checked ? "Memória unificada ligada." : "Memória unificada desligada."; })} />
        <span>Somar RAM, swap e VRAM dedicada para rodar modelos maiores</span>
      </label>
      <p className="muted small">
        Com ela ligada, o modelo é lido do arquivo sob demanda (sem travar tudo na RAM). Passando da RAM útil, o contexto cai para 4096 e o cache de contexto é comprimido (q8_0), e o aquecimento é pulado. Quanto mais do modelo ficar fora da RAM, mais lenta a geração, porque o disco entra no caminho. {vramLine}.
      </p>
      {mem && (
        <p className="small">
          Orçamento: RAM útil {Math.round(mem.ramGb * 0.8 * 10) / 10} GB + swap {mem.swap.totalGb} GB + VRAM dedicada {mem.dedicatedVramGb} GB = <strong>{Math.round((mem.ramGb * 0.8 + mem.swap.totalGb + mem.dedicatedVramGb) * 10) / 10} GB</strong> (RAM útil = 80% da RAM, o resto fica para o sistema).
        </p>
      )}
      {plan && (
        <div className="row">
          <div className="grow">
            <div className="row-title">Este modelo neste perfil: <span className={TIER[plan.tier][0]}>{TIER[plan.tier][1]}</span></div>
            <small>Pesos {plan.weightsGb} GB + cache de contexto ≈ {plan.kvGb} GB + buffers ≈ 0,8 GB = <strong>≈ {plan.needGb} GB</strong> (estimativa). {plan.note}{plan.worstCaseTps != null ? ` Pior caso para modelo denso: ~${plan.worstCaseTps} tokens/s (estimativa pela velocidade do disco, não medida).` : ""}</small>
          </div>
        </div>
      )}
    </div>
  );
}
