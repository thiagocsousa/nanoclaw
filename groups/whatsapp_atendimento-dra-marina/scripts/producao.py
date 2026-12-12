#!/usr/bin/env python3
"""O que a clínica produziu no período. Só leitura, nada ao paciente.

Por procedimento, por convênio, e por profissional quando houver mais de um.

⛔ NÃO CALCULA REPASSE, e isso é deliberado. O percentual de cada médico é
regra de negócio que vive em contrato, não na API — inventar um número ali
seria produzir um valor a pagar que ninguém combinou. Este relatório entrega
a PRODUÇÃO; a divisão é de gente.

⚠️ HOJE É UMA LINHA SÓ. Medido em 11/12/2026: há dois executores cadastrados e
ativos, mas um deles tem ZERO atendimentos no ano — 300 de 300 são da mesma
médica. O corte por profissional existe para quando a Lumis tiver o segundo, e
some do relatório enquanto houver um.

⚠️ VALOR É O DE TABELA, não o recebido. `valor_de_venda` devolve o preço do
procedimento para aquele convênio; desconto concedido, glosa e inadimplência
não aparecem. O relatório diz isso na cara, porque "produção" lida como
"faturamento" é o mal-entendido caro aqui.

⛔ SÓ LEITURA. Sem `chatJid`: fala com o GRUPO.

Uso:
    python3 producao.py             # mês corrente
    python3 producao.py --dias 90
    python3 producao.py --seco
"""
import json
import os
import random
import string
import sys
import time
from collections import defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path

import cnn

IPC_MESSAGES_DIR = Path("/workspace/ipc/messages")
GROUP_FOLDER = "whatsapp_atendimento-dra-marina"
# ⛔ `chatJid` É OBRIGATÓRIO, e a falta dele é SILENCIOSA. O laço de
# `src/ipc.ts` só trata a mensagem quando `data.chatJid && data.text`; sem
# `chatJid` o arquivo atravessa todos os `if` e cai no `fs.unlinkSync`
# incondicional do fim do bloco — apagado sem enviar e SEM LOG.
#
# Descoberto em 12/12/2026 porque o Thiago perguntou "esse resumo vai pra
# onde?". A resposta era: lugar nenhum. Seis scripts meus tinham o mesmo
# defeito e nenhum tinha sido exercitado em produção ainda.
#
# O destino segue a convenção de `crm_fila.py` e `sla_monitor.py`: o número do
# Thiago, por env, pasta `whatsapp_main`.
RELATORIO_JID = os.environ.get("RELATORIO_JID", "558681512111@s.whatsapp.net")
RELATORIO_FOLDER = os.environ.get("RELATORIO_FOLDER", "whatsapp_main")



def rand_id(n=6):
    return "".join(random.choices(string.ascii_lowercase + string.digits, k=n))


def manda_ao_grupo(texto):
    IPC_MESSAGES_DIR.mkdir(parents=True, exist_ok=True)
    fp = IPC_MESSAGES_DIR / ("%d-%s.json" % (int(time.time() * 1000), rand_id()))
    tmp = Path(str(fp) + ".tmp")
    tmp.write_text(json.dumps({
        "type": "message", "origin": "producao",
        "chatJid": RELATORIO_JID,   # obrigatório; ver o ⛔ acima
        "groupFolder": RELATORIO_FOLDER,
        "text": texto,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.rename(fp)


def nomes_executores():
    try:
        r = cnn.pega("/executor-agenda/lista")
        l = r.get("lista") if isinstance(r, dict) else r
        return {e.get("idpessoa"): (e.get("nome") or "?") for e in (l or [])}
    except Exception:
        return {}


def main():
    dias = 30
    if "--dias" in sys.argv:
        dias = int(sys.argv[sys.argv.index("--dias") + 1])
    seco = "--seco" in sys.argv
    hoje = date.today()
    ini = hoje - timedelta(days=dias)

    evs = [e for e in cnn.agenda(ini.isoformat(), hoje.isoformat())
           if e.get("status") == cnn.STATUS_COMPARECEU]

    por_proc = defaultdict(lambda: [0, 0.0])   # qtd, valor
    por_conv = defaultdict(int)
    por_med = defaultdict(int)
    cache, sem_valor = {}, set()
    for e in evs:
        por_med[e.get("idPessoaExecutor")] += 1
        por_conv[e.get("idTipoConvenio")] += 1
        for p in (e.get("procedimentos") or []):
            nome = (p.get("nome") or "?").strip()
            qtd = p.get("quantidade") or 1
            por_proc[nome][0] += qtd
            chave = (p.get("idTipoProcedimento"), e.get("idTipoConvenio"))
            if chave not in cache:
                try:
                    cache[chave] = float(cnn.valor_de_venda(
                        chave[0], chave[1], e.get("data")) or 0)
                except Exception:
                    cache[chave] = None
            v = cache[chave]
            if v:
                por_proc[nome][1] += v * qtd
            else:
                sem_valor.add(nome)

    L = ["💼 *Produção* — últimos %d dias" % dias]
    L.append("")
    L.append("%d atendimentos concluídos." % len(evs))
    L.append("")
    L.append("*Por procedimento*")
    total = 0.0
    for nome, (q, v) in sorted(por_proc.items(), key=lambda x: -x[1][1]):
        total += v
        L.append("• %-28s %3d   %s" % (nome[:28], q,
                                       ("R$ %10.2f" % v) if v else "—"))
    L.append("")
    L.append("*Total de tabela: R$ %.2f*" % total)
    L.append("_valor de tabela, não recebido: desconto, glosa e "
             "inadimplência não entram_")
    if sem_valor:
        # Sem isso, um procedimento sem preço cadastrado sumiria do total e o
        # número pareceria menor sem explicação.
        L.append("⚠️ _sem preço cadastrado: %s_" % ", ".join(sorted(sem_valor)))

    # Só aparece quando há mais de um profissional atendendo. Ver o topo.
    if len([m for m in por_med if m]) > 1:
        nomes = nomes_executores()
        L.append("")
        L.append("*Por profissional*")
        for m, n in sorted(por_med.items(), key=lambda x: -x[1]):
            L.append("• %-28s %3d" % (nomes.get(m, str(m))[:28], n))

    texto = "\n".join(L)
    print(texto)
    if not seco:
        manda_ao_grupo(texto)
    print(json.dumps({"wakeAgent": False}))


try:
    main()
except Exception as e:
    import traceback
    tb = traceback.format_exc()
    try:
        manda_ao_grupo("❌ producao.py quebrou:\n```\n%s\n```" % tb[-1200:])
    except Exception:
        pass
    print(json.dumps({"wakeAgent": False, "data": {"error": str(e)}}))
