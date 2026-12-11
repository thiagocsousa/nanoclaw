#!/usr/bin/env python3
"""Quem operou e entraria no acompanhamento pós-operatório. NÃO ENVIA NADA.

⛔ ESTE SCRIPT É SÓ A DETECÇÃO, e isso é deliberado. O conteúdo de instrução
pós-operatória é MÉDICO: quem escreve é a Dra. Marina, não eu e muito menos um
modelo. Enquanto os textos não existirem, conferidos por ela, este script
lista quem entraria e para. Máquina pronta, texto vazio.

⛔ O GATILHO É `status == FINALIZADO` num evento que tenha procedimento de
CIRURGIA (pedido do Thiago, 11/12/2026).

Como a cirurgia é reconhecida, e por que NÃO pelo tipo de consulta: medido em
11/12/2026 sobre um ano de agenda, 16 dos 17 eventos de cirurgia usam
`idTipoConsulta` 126578, mas UM usa 126577 (CONSULTA) — alguém marcou a
cirurgia num horário de consulta. Casar pelo NOME do procedimento
("CIRURGIA ...") pega os 17; casar pelo tipo de consulta perderia um paciente
e ninguém saberia qual.

✅ `procedimentos` JÁ VEM PREENCHIDO ANTES DE FINALIZAR. Conferido: os 6
eventos `AGENDADO` futuros todos carregam o procedimento. Isso importa porque,
se o procedimento só aparecesse no faturamento, a detecção falharia exatamente
no instante em que o gatilho dispara.

⛔ A ARMADILHA QUE VAI DISPARAR, e por isso a janela olha a DATA DA CIRURGIA e
não o momento em que o status mudou: `FINALIZADO` é o mesmo status que a
clínica põe em toda consulta concluída, e é posto quando alguém tem tempo de
pôr. Uma cirurgia de outubro marcada como finalizada hoje acionaria "primeiro
dia" dois meses depois. Fora da janela o script RECLAMA em vez de pular
calado — paciente que não recebeu nada é justamente o caso em que alguém
precisa saber.

⛔ E A PRIMEIRA RODADA VERIA TUDO DE UMA VEZ: há 10 cirurgias finalizadas entre
27/10 e 03/12. Sem semear o estado, o primeiro envio real seria uma rajada
para dez pacientes operados semanas atrás. Por isso existe `--semear`, que
grava o estado SEM enviar, e por isso ele tem de rodar antes de qualquer
template existir.

Uso:
    python3 cirurgia_coletar.py              # modo seco: quem entraria
    python3 cirurgia_coletar.py --semear     # marca o histórico como já visto
    python3 cirurgia_coletar.py --dias 30    # alarga a janela da consulta
"""
import json
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

import cnn

GRUPO = Path("/workspace/group")
ESTADO = GRUPO / "cirurgia_pos_op_estado.json"

# Quanto para trás a agenda é consultada. Nada a ver com a janela de
# elegibilidade: é só o alcance da consulta à API.
DIAS_CONSULTA = 120

# ⛔ A JANELA DE ELEGIBILIDADE, em dias desde a DATA DA CIRURGIA. Fora dela o
# paciente não entra e o script reclama. Três dias porque instrução de primeiro
# dia que chega no quarto não é instrução, é ruído — e porque o atraso típico
# de marcar FINALIZADO é de horas, não de semanas.
JANELA_DIAS = 3

# Os procedimentos que são cirurgia. Casado por "começa com", sobre o nome em
# maiúsculas, para um nome novo ("CIRURGIA PTERÍGIO") entrar sem código novo.
PREFIXO_CIRURGIA = "CIRURGIA"


def le_estado():
    """{id_do_evento: {"cirurgia": ..., "data": ..., "visto_em": ...}}"""
    try:
        return json.loads(ESTADO.read_text(encoding="utf-8"))
    except Exception:
        return {}


def grava_estado(d):
    tmp = Path(str(ESTADO) + ".tmp")
    tmp.write_text(json.dumps(d, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(ESTADO)


def cirurgias_do_evento(ev):
    return [
        (p.get("nome") or "").strip()
        for p in (ev.get("procedimentos") or [])
        if (p.get("nome") or "").strip().upper().startswith(PREFIXO_CIRURGIA)
    ]


def coleta(dias_consulta):
    """Eventos FINALIZADO com procedimento de cirurgia, mais recentes primeiro."""
    ini = (date.today() - timedelta(days=dias_consulta)).isoformat()
    fim = (date.today() + timedelta(days=1)).isoformat()
    achados = []
    for ev in cnn.agenda(ini, fim):
        if ev.get("status") != cnn.STATUS_COMPARECEU:  # FINALIZADO
            continue
        nomes = cirurgias_do_evento(ev)
        if not nomes:
            continue
        achados.append({
            "id": str(ev.get("id")),
            "data": ev.get("data") or "",
            "cirurgias": nomes,
            # ⚠️ O telefone NÃO é normalizado aqui e o 9º dígito NÃO é
            # adivinhado: quem resolve JID é o core. Tentar consertar o número
            # no script já produziu "sent" para ninguém no passado.
            "telefone": ev.get("telefoneCelularPaciente") or "",
            "id_paciente": ev.get("idPaciente"),
        })
    achados.sort(key=lambda a: a["data"], reverse=True)
    return achados


def dias_desde(d):
    try:
        return (date.today() - date.fromisoformat(d[:10])).days
    except Exception:
        return None


def main():
    dias = DIAS_CONSULTA
    if "--dias" in sys.argv:
        dias = int(sys.argv[sys.argv.index("--dias") + 1])
    semear = "--semear" in sys.argv

    estado = le_estado()
    achados = coleta(dias)
    agora = datetime.now().isoformat(timespec="seconds")

    novos, velhos, repetidos, sem_tel = [], [], [], []
    for a in achados:
        if a["id"] in estado:
            repetidos.append(a)
            continue
        if not a["telefone"]:
            sem_tel.append(a)
            continue
        d = dias_desde(a["data"])
        if d is None or d > JANELA_DIAS:
            velhos.append(a)
        else:
            novos.append(a)

    if semear:
        # Marca TUDO como visto, sem enviar nada. É o que impede a rajada
        # retroativa na primeira rodada de verdade.
        for a in achados:
            estado[a["id"]] = {
                "cirurgias": a["cirurgias"],
                "data": a["data"],
                "visto_em": agora,
                "semeado": True,
            }
        grava_estado(estado)
        print("SEMEADO: %d cirurgia(s) marcadas como já vistas, NADA enviado."
              % len(achados))
        print(json.dumps({"wakeAgent": False}))
        return

    print("ACOMPANHAMENTO PÓS-OPERATÓRIO — modo seco, nada é enviado")
    print("  agenda consultada ..... últimos %d dias" % dias)
    print("  janela de elegibilidade %d dias desde a cirurgia" % JANELA_DIAS)
    print("  estado ................ %d cirurgia(s) já vistas" % len(estado))
    print()
    print("  ENTRARIAM AGORA (%d):" % len(novos))
    for a in novos:
        print("    %s  %-28s  %s dia(s) atrás" %
              (a["data"], " + ".join(a["cirurgias"]), dias_desde(a["data"])))
    if not novos:
        print("    nenhuma")

    if velhos:
        # ⛔ RECLAMA, não pula calado. Ver o aviso no topo.
        print()
        print("  ⚠️  FORA DA JANELA, NÃO RECEBERIAM (%d):" % len(velhos))
        for a in velhos:
            print("    %s  %-28s  %s dia(s) atrás  <- FINALIZADO com atraso?"
                  % (a["data"], " + ".join(a["cirurgias"]),
                     dias_desde(a["data"])))
        print("      Se alguma destas devia ter recebido, é decisão de gente —")
        print("      o script não envia retroativo por conta própria.")

    if sem_tel:
        print()
        print("  ⚠️  SEM TELEFONE NO CADASTRO (%d):" % len(sem_tel))
        for a in sem_tel:
            print("    %s  %s" % (a["data"], " + ".join(a["cirurgias"])))

    print()
    print("  já vistas, ignoradas: %d" % len(repetidos))
    print()
    print("  ⛔ NENHUM TEXTO EXISTE AINDA. Instrução pós-operatória é conteúdo")
    print("     médico: quem escreve é a Dra. Marina. Este script só detecta.")
    print(json.dumps({"wakeAgent": False}))


main()
