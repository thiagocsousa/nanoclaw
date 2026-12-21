#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Avaliação semanal da Lara: o que ela NÃO soube, e por quê.

## ⛔ POR QUE ESTE SCRIPT TRIA ANTES DE ENTREGAR AO AGENTE

Minerei as 285 decisões `DESCONHECIDO` acumuladas em 21/12/2026, lendo uma por
uma. A conclusão desmontou a hipótese com que comecei — "37% de DESCONHECIDO é
buraco de catálogo". Não é. A composição real:

  • fragmento de conversa humana em curso ("Ok", "Manhã", "15h", "Pode ser")
  • mensagem da PRÓPRIA EQUIPE e de clínicas parceiras — inclusive o menu da
    própria clínica ("Sou Caio, assistente da Dra Marina...") e protocolos do
    Hospital do Olho, do Vilar e da Namir
  • spam e prospecção (cosméticos, BPO financeiro, compressas térmicas, um golpe
    de "renovação de ofertas")
  • anexo ou link sem texto
  • E SÓ ENTÃO: pergunta de verdade — e mesmo essas, em boa parte, são escalada
    CORRETA e não buraco de catálogo.

## ⛔ DESCONHECIDO É A RESPOSTA CERTA PARA UMA LISTA DOCUMENTADA

Isto está no `CLAUDE.md` desta pasta, e eu quase propus intenção contra ele.
Escalam DE PROPÓSITO: atestado, receita, laudo, remarcação, desmarcar consulta de
terceiro, consulta em outro endereço, **atendimento online ou domiciliar**,
aceite de exames no mesmo dia, cobertura em hospital específico, encaixe ou lista
de espera, e assunto alheio à clínica.

Das doze "lacunas" que eu tinha listado lendo as 285, DUAS — consulta online e
atendimento domiciliar — estavam nessa lista. Não eram lacunas; eram a regra
funcionando. Sobraram duas ou três candidatas de verdade: prazo da documentação
para o plano, validade dos exames para a cirurgia, e talvez oftalmologia
infantil (hoje parcialmente coberta por `menor_de_idade`).

⚠️ QUEM FOR PROPOR tem de ler aquela lista antes. Propor intenção para item dela
é desfazer uma decisão da clínica, não consertar uma falha.

Um agente que recebesse o balde cru proporia intenção para spam. Então a triagem
é do SCRIPT para o que ele decide COM CONFIANÇA — spam, equipe pelo nome,
parceiro, menu da própria clínica, dados de NF-e, anexo puro, fragmento
curto sem palavra de pergunta.

⚠️ E SÓ ISSO. Tentei fazer o regex dizer "isto é pergunta de paciente novo" e ele
errou nos dois sentidos: "Pode ser ?" passava como pergunta, e "Tem pré OP Faco?"
caía como fragmento por ter 17 caracteres. Separar continuação de buraco de
catálogo exige LER o fio da conversa. Por isso o último balde se chama "a triar"
e não "perguntas": o nome antigo prometia uma decisão que o script não toma.

## ⚠️ O GATE DE CONTATO NOVO JÁ RESOLVEU A MAIOR PARTE

Medido no mesmo dia: antes do gate (até 11/12) eram 756 decisões com 37% de
DESCONHECIDO; depois, 21 decisões com 19%. O gate removeu exatamente a classe
dominante — fragmento de contato que a recepção já atendia. Por isso este script
olha a SEMANA, não o acumulado: o histórico mede uma configuração que não existe
mais.

## ⚠️ VOLUME: ele LISTA, não calcula taxa

São ~21 decisões por semana, das quais ~4 não classificadas. Percentual sobre 4
casos engana — é a mesma armadilha do "0% de conversão" com 8 pessoas. O relatório
mostra as mensagens; quem conclui é quem lê.

## ⛔ SÓ LEITURA, e nada vai a paciente

Nenhuma origem na `DM_ALLOWED_ORIGINS`, e o destino é o grupo de revisão. O
agente PROPÕE; `templates.json` tem texto aprovado pela Marina e não se edita por
robô — mesmo princípio do "o modelo classifica, o host decide".
"""
import json
import os
import random
import re
import string
import sys
import time
import unicodedata
from datetime import datetime, timedelta, timezone
from pathlib import Path

GRUPO = Path("/workspace/group")
FILA = GRUPO / "respostas_pendentes.json"
IPC_MESSAGES_DIR = Path("/workspace/ipc/messages")

# ⛔ `chatJid` é OBRIGATÓRIO e a falta dele é SILENCIOSA: `src/ipc.ts` só trata a
# mensagem com `chatJid && text`; sem ele o arquivo cai num `unlinkSync`
# incondicional — apagado sem enviar e sem log. Seis scripts meus tinham esse
# defeito em 12/12/2026 e nenhum tinha rodado em produção.
RELATORIO_JID = os.environ.get("REVISAO_JID") or os.environ.get(
    "RELATORIO_JID", "558681512111@s.whatsapp.net")
RELATORIO_FOLDER = os.environ.get("RELATORIO_FOLDER", "whatsapp_main")

TZ = timezone(timedelta(hours=-3))  # America/Fortaleza
DIAS = int(os.environ.get("AVALIAR_LARA_DIAS", "7"))


def norm(s):
    s = unicodedata.normalize("NFD", s or "")
    return "".join(c for c in s if unicodedata.category(c) != "Mn").lower()


# --- os motivos, em ordem de precedência -------------------------------------
#
# ⚠️ ORDEM IMPORTA: uma mensagem de parceiro pode ser curta ("HO"), e um spam
# pode vir com anexo. A primeira regra que casar manda, e as mais específicas
# vêm antes.

# Gente da clínica e de parceiros, por NOME. Lido dos dados reais de 21/12/2026.
# ⚠️ Nome próprio é o sinal mais forte que existe aqui: paciente novo não chama
# ninguém pelo nome, porque não sabe o nome de ninguém.
EQUIPE = re.compile(
    r"\b(caio|igor|ruth|bruna|rhayssa|paula|rayssa|lucelia|elayne|nicolly)\b")
# O menu da própria clínica, em qualquer das versões (Bruna virou Caio).
MENU_DA_CLINICA = re.compile(
    r"assistente da .{0,6}dra marina|para agilizarmos o seu atendimento|"
    r"para darmos inicio ao seu atendimento|nao estamos disponiveis no momento")
# Clínica ou hospital parceiro se identificando.
#
# ⛔ DOIS REGEX, e a divisão não é estética. Os termos em prosa casam contra o
# texto NORMALIZADO — a primeira versão escrevia "setor de autorizacao" sem
# acento e buscava no texto com acento, então "setor de autorização" passava
# direto e caía no balde "a triar". Só vi rodando contra os dados reais.
#
# Já "HO" é SIGLA e só vale em caixa alta: no texto normalizado viraria `\bho\b`,
# que casa com qualquer "ho" solto.
PARCEIRO = re.compile(
    r"protocolo de atendimento|setor de autorizacao|hospital de olhos|"
    r"clinica namir|vilar|encaminhar os dados dos pacientes|"
    r"exames estao agendados")
PARCEIRO_SIGLA = re.compile(r"\bHO\b")
# Prospecção: quem vende alguma coisa PARA a clínica.
SPAM = re.compile(
    r"portfolio|nossos produtos|apresentar nossos|combo|perfume|natura|avon|"
    r"gostaria de falar com quem cuida|gestao financeira|contas a pagar|"
    r"renovacao de ofertas|garanta o seu|frete gr[aá]tis|especializada em")
# Só anexo, link ou emoji.
# ⚠️ `search`, não `match`: o nome do arquivo às vezes vem ANTES do marcador
# ("plano_catarata_X.pdf [PDF: attachments/...]") e o "Use: pdf-reader extract"
# vem depois. Ancorar no começo deixava esses passarem como pergunta.
SO_ANEXO = re.compile(
    r"\[(pdf|áudio|audio)[^\]]*\]|pdf-reader extract|^\s*https?://\S+\s*$|^[\W_]+$",
    re.I)
# ⛔ DADOS QUE O PACIENTE PREENCHEU — e este balde existe por DOIS motivos.
#
# Não é pergunta, é o paciente respondendo a uma coleta da clínica. E carrega
# CPF, RG, CEP e telefone: sem este corte, o relatório que vai ao grupo
# imprimiria dado de paciente. Só vi porque conferi a triagem contra os dados
# reais em vez de confiar nela.
#
# ⚠️ É COLETA DE NOTA FISCAL, não de agendamento (Thiago, 21/12/2026). O
# formulário se intitula "Informações para agendamento" — rótulo da clínica —,
# mas os campos entregam outra coisa: CEP, endereço, e-mail e estado civil não
# marcam consulta. São o que a NFS-e exige do tomador, e o `nfse_coletar.py`
# registra por quê: sem CPF E CEP a prefeitura devolve `cpfCnpjTomadorInvalido`
# (L999), que é o erro enganoso cuja causa real era o CEP vazio.
#
# Para a triagem o desfecho é o mesmo — não é pergunta da Lara de qualquer jeito
# —, mas o NOME do balde importa: quem ler o relatório não pode achar que a
# clínica está coletando cadastro quando está coletando dado de nota.
CADASTRO = re.compile(
    r"informacoes para agendamento|\bcpf\b|\brg\b|\bcep\b|estado civil|"
    r"data de nascimento")
# Palavra que indica PERGUNTA de verdade, não continuação.
#
# ⚠️ A primeira versão usava "curto E sem ?" e errava nos dois sentidos: "Pode
# ser ?" é continuação COM interrogação, e "Tem pré OP Faco?" é pergunta de
# verdade com 17 caracteres. O ponto de interrogação não separa nada aqui —
# paciente pontua como quer.
INTERROGA = re.compile(
    r"\b(como|qual|quais|quanto|quantos|onde|porque|por que|tem oftalmo|"
    r"atende|voces fazem|e possivel|da para|preciso|funciona|valida|validade|"
    r"domicilio|online|on-line|presencial|infantil|recibo)\b")


def eh_fragmento(t):
    """Continuação de conversa, não pergunta nova.

    ⚠️ O corte é CONTEÚDO, não tamanho: curto sem palavra de pergunta é
    continuação; curto com ela é pergunta. "Ok" e "Pode ser ?" caem aqui;
    "Tem oftalmologista infantil?" não.
    """
    return len(t) <= 60 and not INTERROGA.search(norm(t))


def motivo(texto):
    t = (texto or "").strip()
    n = norm(t)
    if not t:
        return "vazio"
    if SO_ANEXO.search(t):
        return "anexo/link sem texto"
    if MENU_DA_CLINICA.search(n):
        return "menu/aviso da própria clínica"
    if SPAM.search(n):
        return "spam ou prospecção"
    if CADASTRO.search(n):
        return "dados de NF-e preenchidos pelo paciente"
    if PARCEIRO.search(n) or PARCEIRO_SIGLA.search(t):
        return "clínica ou hospital parceiro"
    if EQUIPE.search(n):
        return "fala com gente da equipe, pelo nome"
    if eh_fragmento(t):
        return "fragmento de conversa em curso"
    return "a triar (o script não decide)"


def quando(item):
    try:
        ms = int(item.get("quando"))
        return datetime.fromtimestamp(ms / 1000 if ms > 1e11 else ms, TZ)
    except Exception:
        return None


def rand_id(n=6):
    return "".join(random.choices(string.ascii_lowercase + string.digits, k=n))


def manda_ao_grupo(texto):
    """⛔ Vai para o grupo de revisão, NUNCA para paciente."""
    IPC_MESSAGES_DIR.mkdir(parents=True, exist_ok=True)
    fp = IPC_MESSAGES_DIR / ("%d-%s.json" % (int(time.time() * 1000), rand_id()))
    tmp = Path(str(fp) + ".tmp")
    tmp.write_text(json.dumps({
        "type": "message",
        "chatJid": RELATORIO_JID,
        "origin": "avaliar_lara",
        "groupFolder": RELATORIO_FOLDER,
        "text": texto,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(fp)


def main():
    if not FILA.exists():
        print("sem fila de revisão: %s não existe" % FILA, file=sys.stderr)
        print(json.dumps({"wakeAgent": False}))
        return 0

    itens = json.loads(FILA.read_text(encoding="utf-8"))
    corte = datetime.now(TZ) - timedelta(days=DIAS)
    semana = [i for i in itens if (q := quando(i)) and q >= corte]

    por_intencao, baldes, perguntas = {}, {}, []
    for i in semana:
        intc = i.get("intencao") or "?"
        por_intencao[intc] = por_intencao.get(intc, 0) + 1
        if intc != "DESCONHECIDO":
            continue
        m = motivo(i.get("pergunta"))
        baldes[m] = baldes.get(m, 0) + 1
        if m == "a triar (o script não decide)":
            perguntas.append(re.sub(r"\s+", " ", i.get("pergunta") or "").strip())

    linhas = ["*Avaliação da Lara* — últimos %d dias" % DIAS, ""]
    linhas.append("Decisões: %d" % len(semana))
    if not semana:
        linhas.append("")
        linhas.append("Nenhuma decisão na janela. Pode ser normal (ela só fala "
                      "com contato novo, na janela dela) — mas se repetir "
                      "semanas seguidas, vale checar se ela está recebendo.")
        manda_ao_grupo("\n".join(linhas))
        print(json.dumps({"wakeAgent": False}))
        return 0

    desc = por_intencao.get("DESCONHECIDO", 0)
    linhas.append("Não classificadas: %d" % desc)
    if baldes:
        linhas.append("")
        linhas.append("*Por que não classificou:*")
        for m, n in sorted(baldes.items(), key=lambda x: -x[1]):
            linhas.append("  %d  %s" % (n, m))
    linhas.append("")
    if perguntas:
        linhas.append("*A triar — o script não soube decidir:*")
        for p in perguntas:
            linhas.append("  • %s" % p[:180])
    else:
        linhas.append("Nada a triar nesta semana — o que não classificou era "
                      "fragmento, equipe, parceiro, cadastro ou spam.")

    # ⚠️ Conta, mas não conclui: com 4 casos não há taxa a calcular. Quem lê é
    # quem decide se virou padrão.
    linhas.append("")
    linhas.append("_Lista, não estatística: o volume semanal não sustenta "
                  "percentual. Ver o cabeçalho do avaliar_lara.py._")

    manda_ao_grupo("\n".join(linhas))
    print("avaliação enviada: %d decisões, %d não classificadas, %d perguntas"
          % (len(semana), desc, len(perguntas)))
    # ⛔ `wakeAgent` só quando há o que propor. Acordar o agente para dizer
    # "nada a propor" gasta container e produz ruído no grupo.
    print(json.dumps({"wakeAgent": bool(perguntas),
                      "data": {"a_triar": perguntas}}))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:  # noqa: BLE001
        print("ERRO: %s" % e, file=sys.stderr)
        print(json.dumps({"wakeAgent": False, "data": {"error": str(e)}}))
        sys.exit(1)
