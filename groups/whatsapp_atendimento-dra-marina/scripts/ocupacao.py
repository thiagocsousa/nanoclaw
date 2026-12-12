#!/usr/bin/env python3
"""Onde a agenda enche e onde fica vazia. Só leitura, nada ao paciente.

Responde a pergunta que todo dono faz de olho: *preciso abrir mais um turno?*
E a resposta costuma ser "não, você precisa mover o turno que já tem".

⛔ OCUPAÇÃO DE VERDADE EXIGE AS DUAS PONTAS: marcado (`/agenda/lista`) mais
livre (`/executor-agenda/disponibilidade`). Contar só o que foi marcado diz
onde a clínica trabalha, não onde ela desperdiça — quinta cheia e terça vazia
dariam o mesmo número se a terça nem tivesse horário aberto.

⚠️ `/disponibilidade` (o unificado) NÃO serve: a API responde "funcionalidade
exclusiva da nova disponibilidade". Quem funciona é o por executor, e ele
exige `idExecutorAgenda` — que é o `id` de `/executor-agenda/lista`, NÃO o
`idpessoa` que aparece na agenda. Os dois são inteiros parecidos e trocá-los
devolve 400.

⛔ A JANELA DA DISPONIBILIDADE É LIMITADA pela API: 14 dias passam, 30 dão
400 ("o período da busca deve ser de no máximo..."). Por isso o intervalo é
fatiado. Medido em 11/12/2026.

⛔ E FALHA NA CAPACIDADE NÃO VIRA "100% OCUPADO". A primeira versão tinha um
`except: continue` em volta da disponibilidade: a chamada estourava pela
janela longa, `livre` ficava zero, e o relatório anunciava "28 de 28 horários
ocupados (100%)" — uma mentira confiante que diz ao dono para abrir outro
turno. Agora a falha é contada e o relatório RECUSA mostrar porcentagem.

⛔ A CAPACIDADE É APRENDIDA DO HISTÓRICO, NÃO DO TEMPLATE DA AGENDA, e esta é
a decisão que separa um número útil de um número falso.

A disponibilidade devolve a GRADE CONFIGURADA, que é larga demais: medido em
11/12/2026, 1.082 horários em 6 semanas, com 88 vagas de domingo, somando dois
executores — um deles com agenda configurada e ZERO atendimentos no ano.
Contra essa grade a clínica aparece com 3% de ocupação, o que é tão enganoso
quanto os 100% da versão anterior, só que para o outro lado.

Então a janela real de trabalho é inferida: os pares (dia da semana, hora) em
que a clínica DE FATO atendeu nas últimas semanas. Fora dela não há ociosidade
a reportar — se a médica nunca atendeu domingo às 7h, aquele horário vazio não
é desperdício, é vida pessoal.

⛔ SÓ LEITURA. Sem `chatJid`: fala com o GRUPO.

Uso:
    python3 ocupacao.py              # próximas 4 semanas
    python3 ocupacao.py --semanas 8
    python3 ocupacao.py --seco       # só imprime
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

DIAS = ["seg", "ter", "qua", "qui", "sex", "sáb", "dom"]
OCUPADO = {"AGENDADO", "CONFIRMADO_PACIENTE", "PRE_ATENDIMENTO",
           cnn.STATUS_COMPARECEU, "EM_ANDAMENTO"}


def rand_id(n=6):
    return "".join(random.choices(string.ascii_lowercase + string.digits, k=n))


def manda_ao_grupo(texto):
    IPC_MESSAGES_DIR.mkdir(parents=True, exist_ok=True)
    fp = IPC_MESSAGES_DIR / ("%d-%s.json" % (int(time.time() * 1000), rand_id()))
    tmp = Path(str(fp) + ".tmp")
    tmp.write_text(json.dumps({
        "type": "message", "origin": "ocupacao",
        "chatJid": RELATORIO_JID,   # obrigatório; ver o ⛔ acima
        "groupFolder": RELATORIO_FOLDER,
        "text": texto,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.rename(fp)


def executores(com_historico):
    """Ativos E que atenderam de fato.

    ⚠️ O filtro por histórico não é zelo: há executor cadastrado e ativo com
    agenda configurada e ZERO atendimentos no ano. A grade vazia dele dobraria
    a capacidade e cortaria a ocupação pela metade.
    """
    r = cnn.pega("/executor-agenda/lista")
    l = r.get("lista") if isinstance(r, dict) else r
    return [e for e in (l or [])
            if e.get("ativo") and e.get("idpessoa") in com_historico]


def faixa(hora):
    """A hora cheia, como rótulo. 14:30 e 14:50 contam na mesma faixa."""
    try:
        return int(str(hora)[:2])
    except Exception:
        return None


def _apura(hoje, fim, semanas):
    # ⛔ A janela REAL: onde a clínica atendeu nas últimas 8 semanas. Ver o
    # aviso no topo. O piso de 3 evita que um atendimento solto num sábado de
    # madrugada vire "faixa de trabalho".
    hist = defaultdict(int)
    for ev in cnn.agenda((hoje - timedelta(weeks=8)).isoformat(),
                         hoje.isoformat()):
        if ev.get("status") != cnn.STATUS_COMPARECEU:
            continue
        try:
            d = date.fromisoformat((ev.get("data") or "")[:10])
        except Exception:
            continue
        h = faixa(ev.get("horaInicio"))
        if h is not None:
            hist[(d.weekday(), h)] += 1
    JANELA_REAL = {k for k, n in hist.items() if n >= 3}
    if not JANELA_REAL:
        return None

    marcado = defaultdict(int)
    por_semana = defaultdict(lambda: [0, 0])
    for ev in cnn.agenda(hoje.isoformat(), fim.isoformat()):
        if ev.get("status") not in OCUPADO:
            continue
        try:
            d = date.fromisoformat((ev.get("data") or "")[:10])
        except Exception:
            continue
        h = faixa(ev.get("horaInicio"))
        if h is not None and (d.weekday(), h) in JANELA_REAL:
            marcado[(d.weekday(), h)] += 1
            por_semana[(d - hoje).days // 7][0] += 1

    livre = defaultdict(int)
    quem, falhas = [], []
    JANELA = 14   # teto da API; ver o ⛔ no topo
    atenderam = {ev.get("idPessoaExecutor")
                 for ev in cnn.agenda((hoje - timedelta(weeks=8)).isoformat(),
                                      hoje.isoformat())
                 if ev.get("status") == cnn.STATUS_COMPARECEU}
    for ex in executores(atenderam):
        slots, erro = [], None
        ini = hoje
        while ini < fim:
            ate = min(ini + timedelta(days=JANELA - 1), fim)
            try:
                parte = cnn.pega("/executor-agenda/disponibilidade",
                                 idExecutorAgenda=ex["id"],
                                 data=ini.isoformat(), dataFim=ate.isoformat())
                slots += (parte or [])
            except Exception as e:
                erro = str(e)[:80]
                break
            ini = ate + timedelta(days=1)
        if erro:
            falhas.append("%s (%s)" % (ex.get("nome", "?"), erro))
            continue
        if not slots:
            continue
        quem.append(ex.get("nome", "?"))
        for s in slots:
            try:
                d = date.fromisoformat((s.get("data") or "")[:10])
            except Exception:
                continue
            h = faixa(s.get("horaInicio"))
            if h is not None and (d.weekday(), h) in JANELA_REAL:
                livre[(d.weekday(), h)] += 1
                por_semana[(d - hoje).days // 7][1] += 1

    return marcado, livre, por_semana, quem, falhas


def calcula(semanas=4):
    """Os números da ocupação, sem imprimir nem mandar nada.

    ⚠️ Existe para o `resumo_semanal.py` reusar sem duplicar a inferência da
    janela real de trabalho — que é a parte difícil e a que já errou duas
    vezes. Duas cópias dela divergiriam, e a do resumo erraria calada.
    """
    hoje = date.today()
    fim = hoje + timedelta(weeks=semanas)
    return _apura(hoje, fim, semanas)


def main():
    semanas = 4
    if "--semanas" in sys.argv:
        semanas = int(sys.argv[sys.argv.index("--semanas") + 1])
    seco = "--seco" in sys.argv

    dados = _apura(date.today(), date.today() + timedelta(weeks=semanas),
                   semanas)
    if dados is None:
        print("histórico insuficiente para inferir a janela de trabalho.")
        print(json.dumps({"wakeAgent": False}))
        return
    marcado, livre, por_semana, quem, falhas = dados

    chaves = sorted(set(marcado) | set(livre))
    if not chaves:
        print("sem dados de agenda nas próximas %d semanas." % semanas)
        print(json.dumps({"wakeAgent": False}))
        return

    L = ["📅 *Ocupação da agenda* — próximas %d semanas" % semanas]
    L.append("")
    if falhas:
        # ⛔ Sem capacidade não há ocupação. Dizer "100%" aqui seria mandar o
        # dono abrir um turno que ele não precisa.
        L.append("⚠️ *Não consegui ler a capacidade* — sem isso não dá para "
                 "calcular ocupação:")
        for f in falhas:
            L.append("• %s" % f)
        L.append("")
        L.append("Marcados no período: %d." % sum(marcado.values()))
        texto = "\n".join(L)
        print(texto)
        if not seco:
            manda_ao_grupo(texto)
        print(json.dumps({"wakeAgent": False}))
        return
    tot_m = sum(marcado.values())
    tot_l = sum(livre.values())
    cap = tot_m + tot_l
    L.append("*Geral:* %d de %d horários ocupados (%.0f%%)"
             % (tot_m, cap, 100.0 * tot_m / cap if cap else 0))
    L.append("")

    # Por dia da semana, só os dias que têm capacidade.
    por_dia = defaultdict(lambda: [0, 0])
    for (wd, h) in chaves:
        por_dia[wd][0] += marcado[(wd, h)]
        por_dia[wd][1] += livre[(wd, h)]
    L.append("")
    L.append("*Por semana* (1 = a que vem)")
    for k in sorted(por_semana):
        m, lv = por_semana[k]
        c = m + lv
        if c:
            L.append("• semana %d — %d/%d (%.0f%%)" % (k + 1, m, c,
                                                       100.0 * m / c))
    L.append("")
    L.append("*Por dia*")
    for wd in sorted(por_dia):
        m, lv = por_dia[wd]
        c = m + lv
        L.append("• %s — %d/%d (%.0f%%)" % (DIAS[wd], m, c,
                                            100.0 * m / c if c else 0))

    # ⚠️ Só aponta o que tem capacidade suficiente para a conta significar
    # algo. Uma faixa com 2 horários no mês vira "0% ocupada" e não diz nada.
    # ⚠️ Sobre TODO o período, de propósito: aqui a pergunta é estrutural
    # ("segunda de manhã nunca enche"), não "ainda não marcaram". O piso de 4
    # evita que faixa rara vire conclusão.
    vazios = [((wd, h), marcado[(wd, h)], marcado[(wd, h)] + livre[(wd, h)])
              for (wd, h) in chaves
              if marcado[(wd, h)] + livre[(wd, h)] >= 4]
    vazios.sort(key=lambda x: (x[1] / x[2], -x[2]))
    piores = [v for v in vazios if v[1] / v[2] < 0.5][:5]
    if piores:
        L.append("")
        L.append("*Faixas que mais sobram*")
        for (wd, h), m, c in piores:
            L.append("• %s %02dh — %d de %d (%.0f%%)"
                     % (DIAS[wd], h, m, c, 100.0 * m / c))

    if quem:
        L.append("")
        L.append("_capacidade de: %s_" % ", ".join(quem))
        L.append("_janela de trabalho inferida do histórico de 8 semanas_")

    texto = "\n".join(L)
    print(texto)
    if not seco:
        manda_ao_grupo(texto)
    print(json.dumps({"wakeAgent": False}))


if __name__ == "__main__":
  try:
    main()
  except Exception as e:
    import traceback
    tb = traceback.format_exc()
    try:
        manda_ao_grupo("❌ ocupacao.py quebrou:\n```\n%s\n```" % tb[-1200:])
    except Exception:
        pass
    print(json.dumps({"wakeAgent": False, "data": {"error": str(e)}}))
