#!/usr/bin/env python3
"""Retrato dos telefones que a clínica já conhece. Só leitura, não envia nada.

⛔ PARA QUE SERVE: a Lara só fala com contato NOVO (Thiago, 12/12/2026), e
"novo" inclui "não tem cadastro". O canal é Node e não tem cliente da CnN —
consultar a API a cada mensagem seria lento e frágil. Então este script grava
um retrato diário, e o canal lê o arquivo.

⛔ GRAVA SÓ A CHAVE DO TELEFONE, nada mais. Nome, CPF e nascimento não entram:
o arquivo existe para responder sim/não, e dado de paciente que não precisa
existir não deve existir. São 1.368 pacientes — ~18 KB de chaves.

⚠️ ESCRITA ATÔMICA E SÓ SE DEU CERTO. Se a API falhar no meio, o arquivo
antigo FICA. Um retrato pela metade é pior que um retrato de ontem: o canal
falha fechado quando o arquivo está vazio, então meio arquivo faria a Lara
falar com quem está na metade que não veio.

Uso:
    python3 pacientes_conhecidos.py
"""
import json
import sys
from pathlib import Path

import cnn

GRUPO = Path("/workspace/group")
SAIDA = GRUPO / "pacientes_conhecidos.json"


def chave(tel):
    """55 + DDD + 8 últimos. QUINTA cópia — idêntica às outras, e
    `src/crm-chave-copias.test.ts` cobra que continuem iguais. O equivalente
    em TypeScript é `chaveTelefone` em `src/contato-novo.ts`."""
    d = "".join(c for c in str(tel or "") if c.isdigit())
    if len(d) < 10:
        return None
    if not d.startswith("55"):
        d = "55" + d
    return "55" + d[2:4] + d[-8:]


def main():
    chaves, pagina, paginas = set(), 0, 1
    while pagina < paginas:
        r = cnn.pega("/paciente/lista", pagina=pagina, registrosPorPagina=200)
        paginas = r.get("totalPaginas") or 1
        for p in (r.get("lista") or []):
            c = (p.get("contato") or {})
            for campo in ("telefoneCelular", "telefoneResidencial",
                          "telefoneRecados", "telefoneComercial"):
                k = chave(c.get(campo))
                if k:
                    chaves.add(k)
        pagina += 1

    if not chaves:
        # ⛔ Não sobrescreve com vazio. Ver o aviso no topo.
        print("ERRO: nenhuma chave lida — arquivo anterior preservado.",
              file=sys.stderr)
        print(json.dumps({"wakeAgent": False}))
        sys.exit(1)

    tmp = Path(str(SAIDA) + ".tmp")
    tmp.write_text(json.dumps(sorted(chaves)), encoding="utf-8")
    tmp.replace(SAIDA)
    print("retrato gravado: %d telefones de %d páginas" % (len(chaves), paginas))
    print(json.dumps({"wakeAgent": False}))


main()
