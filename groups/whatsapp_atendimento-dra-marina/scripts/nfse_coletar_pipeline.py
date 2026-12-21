#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
CRON da NFS-e (roda 18:30 seg-sex). Coleta os particulares da Clínica nas Nuvens (janela
móvel, CUMULATIVO por receita_id já emitido), salva a lista pendente e acorda o
agente pra apresentar no grupo do atendimento p/ aprovação.

Saída: última linha = JSON {wakeAgent, data} (contrato do task-scheduler).
Nada é emitido aqui. Credenciais da CNN via env CNN_CLIENT_ID/SECRET/CID.
"""
import json
import os
import sys
from datetime import date, datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nfse_coletar as nc  # noqa: E402

GROUP = os.environ.get("NANOCLAW_GROUP_DIR", "/workspace/group")
PENDING_FILE = os.path.join(GROUP, "pending_nfse.json")
EMITIDAS_FILE = os.path.join(GROUP, "nfse_emitidas.json")
IGNORADAS_FILE = os.path.join(GROUP, "nfse_ignoradas.json")  # descartadas sem emitir
JANELA_DIAS = int(os.environ.get("NFSE_JANELA_DIAS", "45"))
# Corte "daqui pra frente": só coleta pagamentos a partir desta data (YYYY-MM-DD).
# Ignora o backlog. Se não setado, usa a janela móvel de JANELA_DIAS.
NFSE_INICIO = os.environ.get("NFSE_INICIO")


# ⛔ QUINTA CÓPIA da `chave`, de propósito — ver o docstring da de `crm_origem.py`
# e `src/crm-chave-copias.test.ts`, que cobra que as cópias continuem idênticas.
# Um módulo novo daria cinco definições onde havia quatro; o risco real não é a
# cópia, é uma delas divergir.
def chave(tel):
    """55 + DDD + 8 últimos. Faz 12 e 13 dígitos do mesmo celular baterem.

    ⚠️ Mesma chave do `lembrete_coletar.py`. Não "melhore" para comparar o
    número inteiro: metade dos cadastros tem o 9º dígito e metade não, e
    comparar string crua rachava a mesma pessoa em duas linhas.
    """
    d = "".join(c for c in str(tel or "") if c.isdigit())
    if len(d) < 10:
        return None
    if not d.startswith("55"):
        d = "55" + d
    return "55" + d[2:4] + d[-8:]


SLA = os.path.join(GROUP, "atendimento_sla.jsonl")
# Quem PEDIU a nota, com a palavra. Calibrado nos dados reais em 21/12/2026.
#
# ⚠️ O formulário preenchido fica de FORA: ele é a resposta à pergunta da clínica,
# não o pedido, e casaria em "nota" por acidente. Sem este corte, todo mundo que
# mandou os dados viraria "pediu".
#
# ⚠️ Só `direction == "in"`. A calibração mostrou que quase toda menção a "nota
# fiscal" no log é `out` — a clínica pedindo os dados e depois entregando a nota.
# Contar aquilo marcaria como "pediu" justamente quem NÃO pediu.
def _dentro_da_janela(ts, corte):
    """ISO ou epoch, os dois. Falha ABERTA: data ilegível conta como recente.

    ⚠️ Aberta de propósito, e agora com o tipo certo: a marca é sinal de
    prioridade, não trava de emissão. Perder a marca de quem pediu custa menos
    que barrar uma nota por causa de uma data mal gravada.
    """
    if ts is None:
        return True
    try:
        if isinstance(ts, str) and "-" in ts:
            return datetime.fromisoformat(ts.replace("Z", "+00:00")) >= corte
        return datetime.fromtimestamp(int(ts), timezone.utc) >= corte
    except Exception:
        return True



def quem_pediu_nota(dias=60):
    """Chaves de telefone que pediram nota ou recibo, em palavras.

    ⚠️ Janela larga (60 dias) de propósito: o pedido costuma vir DEPOIS do
    atendimento, e a janela fiscal da coleta é de 45. Casar só dentro da janela
    fiscal perderia quem pediu na semana seguinte.

    ⚠️ Falha ABERTA, não fechada: sem o log, devolve conjunto vazio e o pipeline
    segue sem a marca. É sinal de prioridade, não trava de emissão — e uma marca
    ausente custa menos que uma emissão que não acontece.
    """
    import re
    import unicodedata

    pediu = re.compile(r"nota fiscal|\bnfe?\b|\bnota\b|recibo")
    formulario = re.compile(r"informacoes para agendamento|nome completo:")
    # ⛔ TEMPLATE COM PLACEHOLDER NÃO PREENCHIDO é robô, não gente. Sete das
    # dez "pedidas" eram a mesma mensagem — "Olá {{1}}. A etapa registrada
    # anteriormente foi concluída..." — de algum sistema de pesquisa, marcada
    # como `in`. `{{` cru é a assinatura: pessoa nenhuma digita isso.
    robo = re.compile(r"\{\{")
    corte = datetime.now(timezone.utc) - timedelta(days=dias)
    achados = set()
    try:
        with open(SLA, encoding="utf-8") as fh:
            for linha in fh:
                try:
                    r = json.loads(linha)
                except Exception:
                    continue
                if r.get("direction") != "in":
                    continue
                # ⛔ O `timestamp` daqui é STRING ISO, não epoch. A primeira
                # versão fazia `int(ts)`, falhava sempre e caía no `except` —
                # a janela NUNCA filtrou nada, e o fail-open que eu mesmo
                # documentei escondeu o erro de tipo.
                if not _dentro_da_janela(r.get("timestamp"), corte):
                    continue
                t = r.get("text") or ""
                n = unicodedata.normalize("NFD", t)
                n = "".join(c for c in n
                            if unicodedata.category(c) != "Mn").lower()
                if not pediu.search(n) or formulario.search(n):
                    continue
                if robo.search(t):
                    continue
                k = chave(r.get("phone") or (r.get("jid") or "").split("@")[0])
                if k:
                    achados.add(k)
    except OSError:
        return set()
    return achados


def _load_ids(path):
    if os.path.exists(path):
        return set(map(str, json.loads(open(path, encoding="utf-8").read())))
    return set()


def main():
    # dedup: exclui as JÁ EMITIDAS e as IGNORADAS (descartadas sem emitir)
    emitidas = _load_ids(EMITIDAS_FILE) | _load_ids(IGNORADAS_FILE)
    d1 = date.today().isoformat()
    d0 = NFSE_INICIO or (date.today() - timedelta(days=JANELA_DIAS)).isoformat()

    # ⛔ Era Playwright + `nc.login(pw)` + `nc.coletar(pg, csrf, d0, d1, emitidas)`.
    #
    # Em 25/10/2026 eu reescrevi o `nfse_coletar.py` para a CNN (HTTP puro, sem
    # navegador) e NÃO olhei o único arquivo que o chama — este. O `nc.login`
    # deixou de existir e o `coletar` passou a receber três argumentos, então o
    # cron das 18:30 ia morrer em `AttributeError` na primeira execução depois
    # da virada.
    #
    # ⚠️ E o sintoma NÃO foi um erro visível. O `pending_nfse.json` continuou
    # no disco com a coleta de 23/10 — a última que rodou, ainda do iClinic —,
    # e a emissão seguiu lendo aquele arquivo velho. Em 26/10 a recepção
    # preencheu o bairro da paciente no sistema e o item continuou falhando com
    # "faltou xBairro", porque o cadastro vinha de um retrato de três dias
    # antes. Arquivo de ontem é indistinguível de arquivo de hoje para quem lê,
    # e foi por isso que pareceu cache.
    out = nc.coletar(d0, d1, emitidas)

    pend = out["diretos"] + out["cirurgias"]
    itens = []
    for i, it in enumerate(pend, 1):
        tom = it["tomador"]
        itens.append({
            "n": i,
            "receita_id": it["receita_id"],
            "origem": it["origem"],
            "servico": it["servico"],
            "valor": it["valor"],
            "pay_date": it.get("pay_date"),
            "paciente": it["paciente"],
            "tomador": tom,                       # dict completo (nome/doc/tipo/endereco/telefone)
        })

    # cadastro incompleto (sem CPF/CNPJ ou sem CEP/município) — não emitível; traz o motivo.
    # ref "C1, C2..." + receita_id → permite descartar (deixar pra lá) os que nunca
    # serão emitidos, via nfse_ignorar.py, pra a lista não acumular.
    sem_cpf = [{"ref": f"C{i}", "receita_id": x["receita_id"],
                "paciente": x["paciente"], "servico": x["servico"], "valor": x["valor"],
                "motivo": x.get("motivo") or "cadastro incompleto"}
               for i, x in enumerate(out["sem_cpf"], 1)]

    payload = {"gerado_em": datetime.now().strftime("%Y-%m-%dT%H:%M:%S"),
               "janela": [d0, d1], "itens": itens, "sem_cpf": sem_cpf}
    os.makedirs(GROUP, exist_ok=True)
    with open(PENDING_FILE, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False)

    # Quem pediu a nota com a palavra. Ver `quem_pediu_nota`.
    pediram = quem_pediu_nota()
    # dados enxutos p/ o agente montar a mensagem de aprovação
    data = {
        "total": len(itens),
        "pendentes": [{"n": x["n"], "paciente": x["paciente"], "servico": x["servico"],
                       "valor": x["valor"], "tomador": x["tomador"].get("nome"),
                       "doc": x["tomador"].get("doc"),
                       "origem": x["tomador"].get("origem"),   # 'pagador' ou 'paciente'
                       "tem_telefone": bool(x["tomador"].get("telefone")),
                       # ⚠️ Booleano, nunca o número: o telefone fica DENTRO do
                       # script, igual ao `tem_telefone` acima. O agente precisa
                       # saber que pediu, não precisa do contato.
                       "pediu_nota": chave(x["tomador"].get("telefone")) in pediram}
                      for x in itens],
        "sem_cpf": sem_cpf,
        "janela": [d0, d1],
    }
    # aciona se há emitíveis OU bloqueadas sem CPF (pra avisar de preencher o cadastro)
    print(json.dumps({"wakeAgent": bool(itens) or bool(sem_cpf), "data": data},
                     ensure_ascii=False))


if __name__ == "__main__":
    main()
