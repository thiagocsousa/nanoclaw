#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""A injeção da passada cai ACIMA do cursor que o host já leu?

## Por que isto existe

Em 22/12/2026 a passada produzia `SEM RESPOSTA` em todo turno e o host nem
tentava atender. Medido com a rodada travada:

    cursor do host (router_state.last_rowid) = 21523
    rowid das mensagens injetadas            = 21521 … 21523
    max(rowid) da tabela inteira             = 21523

O host lê `WHERE rowid > last_rowid`. O `isola_cenario` apaga as mensagens do
chat antes de cada cenário e `messages` tem chave primária COMPOSTA, logo o
rowid é o implícito e **sem AUTOINCREMENT o SQLite reaproveita os liberados**.
Apagava três linhas, reinseria nos mesmos três números, e o host nunca mais via
nenhuma.

Funcionava às vezes — e foi isso que me custou duas noites atribuindo o sintoma
a cascata, saturação e pacing: tráfego real empurra o rowid global para cima e
as injeções caem acima do cursor. Numa noite parada, nada empurra.

Este checador monta um banco de brinquedo com o mesmo esquema, simula o ciclo
apaga-e-reinsere e exige que a linha nova fique acima do cursor.
"""
import importlib.util, sqlite3, sys, tempfile, os

spec = importlib.util.spec_from_file_location('tl', 'scripts/testar-lara.py')
sys.argv = ['x', '--listar']
tl = importlib.util.module_from_spec(spec); spec.loader.exec_module(tl)

ESQUEMA = """
CREATE TABLE messages (id TEXT, chat_jid TEXT, sender TEXT, sender_name TEXT,
  content TEXT, timestamp TEXT, is_from_me INTEGER, is_bot_message INTEGER
  DEFAULT 0, PRIMARY KEY (id, chat_jid));
CREATE TABLE router_state (key TEXT PRIMARY KEY, value TEXT);
"""

caminho = tempfile.mktemp(suffix='.db')
db = sqlite3.connect(caminho); db.row_factory = sqlite3.Row
db.executescript(ESQUEMA)
for i in range(1, 24):
    db.execute("INSERT INTO messages (id, chat_jid, content, timestamp,"
               " is_from_me, is_bot_message) VALUES (?,?,?,?,0,0)",
               ('m%d' % i, 'chat@g.us', 'oi', '2026-12-22T00:00:00.000Z'))
db.execute("INSERT INTO router_state VALUES ('last_rowid','23')")
db.commit()

# o ciclo que quebrava: apaga o chat e reinsere
db.execute("DELETE FROM messages WHERE chat_jid='chat@g.us'")
db.commit()
livre = db.execute("SELECT COALESCE(MAX(rowid),0) m FROM messages").fetchone()['m']
print('depois do DELETE: max(rowid)=%d, cursor do host=23' % livre)

novo = tl.proximo_rowid(db)
db.execute("INSERT INTO messages (rowid, id, chat_jid, content, timestamp,"
           " is_from_me, is_bot_message) VALUES (?,?,?,?,?,1,0)",
           (novo, 'novo', 'chat@g.us', 'teste', '2026-12-22T23:00:00.000Z'))
db.commit()
gravado = db.execute("SELECT rowid FROM messages WHERE id='novo'").fetchone()['rowid']
print('rowid escolhido  : %d' % novo)
print('rowid gravado    : %d' % gravado)
# ⛔ E A COLISÃO: o host também insere. Em 22/12 ele ocupou o número entre o
# cálculo e o INSERT, derrubando a passada no 10º cenário.
db.execute("INSERT INTO messages (rowid, id, chat_jid, content, timestamp,"
           " is_from_me, is_bot_message) VALUES (?,?,?,?,?,0,1)",
           (tl.proximo_rowid(db), 'host', 'outro@g.us', 'do host',
            '2026-12-22T23:01:00.000Z'))
db.commit()
depois = tl.proximo_rowid(db)
print('apos o host gravar: proximo=%d' % depois)
assert depois > gravado + 1, 'nao subiu acima da linha do host'

db.close(); os.unlink(caminho)

assert novo > 23, 'escolheu %d, que o host JÁ LEU (cursor 23)' % novo
assert gravado == novo, 'o banco gravou %d, não %d' % (gravado, novo)
print('\nOK: a injeção cai acima do cursor, mesmo com os rowid liberados pelo DELETE.')
