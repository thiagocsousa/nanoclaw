import fs from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

/**
 * ⛔ A orientação pré-operatória é CONTEÚDO MÉDICO e é da Dra. Marina. Este
 * teste não julga o texto — ele cobra as três coisas que, se mudarem em
 * silêncio, transformam a mensagem dela em outra coisa.
 */
const PASTA = path.join(
  process.cwd(),
  'groups/whatsapp_atendimento-dra-marina/scripts',
);
const TEXTOS = fs.readFileSync(path.join(PASTA, 'textos_pre_op.py'), 'utf-8');
const SCRIPT = fs.readFileSync(path.join(PASTA, 'cirurgia_pre_op.py'), 'utf-8');
const corpo = (fonte: string) =>
  fonte
    .split('\n')
    .filter((l) => !l.trim().startsWith('#'))
    .join('\n');

describe('texto pré-operatório', () => {
  // ⛔ LASIK: o documento refrativo dela é "Técnica PRK". Mandar PRK para
  // paciente de LASIK seria pior que não mandar nada, e HÁ LASIK na agenda.
  it('as três cirurgias têm texto próprio', () => {
    const mapa = TEXTOS.slice(
      TEXTOS.indexOf('POR_CIRURGIA = {'),
      TEXTOS.indexOf('def texto('),
    );
    // ✅ Desde 19/12/2026 os três têm pré-operatório. Antes a LASIK não
    // tinha e este teste cobrava a ausência.
    for (const c of ['CIRURGIA CATARATA', 'CIRURGIA PRK', 'CIRURGIA LASIK']) {
      expect(mapa, c).toContain(c);
    }
  });

  // Pedido do Thiago em 11/12/2026: só instrução clínica.
  //
  // ⚠️ Olha SÓ os templates, não o arquivo. A primeira versão varria o
  // arquivo inteiro e falhava no docstring — que cita "pagamento" justamente
  // para registrar o que foi removido. Um teste que proíbe explicar a regra
  // obriga a apagar a explicação para ficar verde.
  it('não fala de pagamento nem de guias', () => {
    const templates = TEXTOS.slice(
      TEXTOS.indexOf('CATARATA = ('),
      TEXTOS.indexOf('POR_CIRURGIA = {'),
    );
    expect(templates.length).toBeGreaterThan(500);
    const texto = templates.toLowerCase();
    for (const proibido of ['pagamento', 'guias', 'boleto', 'pix']) {
      expect(texto, `"${proibido}" voltou ao texto`).not.toContain(proibido);
    }
  });

  // ⛔ O repositório é PÚBLICO. O telefone da médica já vazou uma vez.
  it('o telefone da médica vem do ambiente, não do arquivo', () => {
    expect(TEXTOS).toContain('TELEFONE_MEDICA');
    expect(TEXTOS).not.toMatch(/\b9{0,1}\d{4}[-\s]?\d{4}\b/);
  });

  // ⛔ A agenda tem hora, mas o documento dela diz que o hospital confirma o
  // horário de chegada um dia antes. Horário que o hospital contradiz faz o
  // paciente perder a cirurgia.
  // ⛔ A regra que importa é NUNCA O HORÁRIO: a agenda tem hora, mas quem
  // confirma a chegada é o hospital, um dia antes. Horário que o hospital
  // depois contradiz faz o paciente perder a cirurgia.
  //
  // ⚠️ A DATA deixou de ser usada em 19/12/2026: os três textos novos dizem
  // "Amanhã", porque passaram a sair na véspera. A primeira versão deste
  // teste exigia `{data_cirurgia}` e falhou na troca — corretamente, porque
  // a mudança merecia ser notada.
  it('a mensagem nunca leva o horário', () => {
    expect(corpo(SCRIPT)).not.toContain('horaInicio');
    for (const t of ['CIRURGIA CATARATA', 'CIRURGIA PRK', 'CIRURGIA LASIK']) {
      expect(TEXTOS, t).toContain(t);
    }
  });
});

describe('guardas do envio', () => {
  // ⛔ Marcador ANTES do envio: a outra ordem manda orientação cirúrgica duas
  // vezes. Errar deixando de mandar é melhor que errar mandando em dobro.
  it('o marcador é gravado antes de agendar a task', () => {
    expect(corpo(SCRIPT)).toContain(
      'grava_estado(estado)\n        escreve_task',
    );
  });

  // ⛔ ESCALONAMENTO, regra do Thiago para TODOS os pipelines (11/12/2026).
  // Este script nasceu enviando em laço no mesmo segundo e foi o único furo
  // que a auditoria daquele dia encontrou — e era meu.
  it('escalona em vez de disparar em rajada', () => {
    const c = corpo(SCRIPT);
    expect(c).toMatch(/random\.randint\(\s*INTERVALO_MIN,\s*INTERVALO_MAX\)/);
    expect(c).toContain('"schedule_type": "once"');
    // ⚠️ O coletor escreve mensagem SIM — para o GRUPO, em `avisa_grupo`, e
    // desde 12/12/2026 com `chatJid`, porque sem ele o IPC apaga o arquivo em
    // silêncio. Então "não tem chatJid" deixou de ser prova de nada: a
    // propriedade real é o DESTINO. Grupo termina em `@g.us`; paciente, em
    // `@s.whatsapp.net`. A versão anterior deste teste usava o atalho errado
    // e quebrou quando o aviso ao grupo ganhou destino.
    expect(c).not.toContain('@s.whatsapp.net');
    expect(c).toContain('CHAT_JID');
    expect(c).toContain('send_pre_op.py');
  });

  it('modo seco é o padrão: só envia com --enviar', () => {
    const c = corpo(SCRIPT);
    expect(c).toContain('enviar = "--enviar" in sys.argv');
    expect(c).toContain('if not enviar:');
  });

  it('cirurgia sem texto nunca vira envio', () => {
    const c = corpo(SCRIPT);
    const i = c.indexOf('sem_texto.append(item)');
    expect(i).toBeGreaterThan(-1);
    // O `continue` logo depois é o que impede o item de chegar a candidatos.
    expect(c.slice(i, i + 80)).toContain('continue');
  });

  it('a origem está na allowlist que deixa falar com paciente', () => {
    const ipc = fs.readFileSync(
      path.join(process.cwd(), 'src/ipc.ts'),
      'utf-8',
    );
    const lista = ipc.slice(
      ipc.indexOf('DM_ALLOWED_ORIGINS'),
      ipc.indexOf('export function patientDmBlocked'),
    );
    expect(lista).toContain("'send_pre_op'");
    expect(SCRIPT).toContain('ORIGIN = "send_pre_op"');
  });
});
