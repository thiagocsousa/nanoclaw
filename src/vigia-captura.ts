/**
 * O alarme de "a observação parou de observar".
 *
 * ⛔ Nasceu em 22/10/2026, de duas horas perdidas no primeiro dia da semana de
 * observação. O canal do atendimento ficou estritamente outbound porque faltava
 * uma env (`DM_OBSERVACAO_FOLDER`), e o sintoma era NADA: sem log, sem erro,
 * sem alerta. Oito pacientes escreveram entre 18:23 e 19:57 UTC e nenhuma
 * mensagem foi gravada. Quem percebeu foi o Thiago, olhando um grupo vazio.
 *
 * A lição é a que mais se repetiu naquele dia: **conferir configuração não é
 * conferir funcionamento.** Três vezes eu disse "está ligado" tendo verificado
 * que as variáveis resolviam, e nenhuma vez tendo verificado que uma mensagem
 * de paciente virava turno.
 *
 * ⚠️ Silêncio é ambíguo de propósito, e o alarme não finge o contrário: pode
 * ser captura quebrada OU clínica parada. Ele diz "há N minutos sem DM", que é
 * o fato, e deixa o julgamento com o humano. Um alarme que afirmasse "a
 * captura quebrou" mentiria metade das vezes e seria ignorado na outra metade.
 */

/**
 * Quanto silêncio, dentro do expediente, já merece um aviso.
 *
 * ⛔ ERA 45 MIN, e o número estava abaixo do normal da clínica — medido só em
 * 21/12/2026, depois de um apagão de dez dias que este alarme não comunicou.
 * Intervalo entre DMs de paciente, mesmo dia útil, 40 dias saudáveis (4.579
 * amostras):
 *
 * | p50 | p75 | p90 | p95 | p98 | p99 | máx |
 * |---|---|---|---|---|---|---|
 * | 0 | 2 | 8 | 16 | 32 | **57** | 358 |
 *
 * Com 45 min o alarme dispara DENTRO do p99 — ou seja, em dia normal, por
 * construção. E disparava: 11 vezes por dia, todo dia útil, de 23/11 a 18/12,
 * inclusive em dias de tráfego perfeito. Trinta dias ensinando a não ler.
 *
 * | limiar | disparos/dia útil no período SADIO |
 * |---|---|
 * | 45 min | 1,6 |
 * | 90 min | 0,6 |
 * | **180 min** | **0,3** |
 *
 * 180 min é ~1 falso positivo a cada 3 dias úteis, contra 11 por dia. E o
 * custo de demorar mais a tocar caiu para quase nada, porque o caso grave
 * agora tem alarme próprio e imediato: `avisoDeSessaoQuebrada`, em
 * `vigia-descriptografia.ts`, que não espera silêncio nenhum.
 */
export const SILENCIO_SUSPEITO_MS = 180 * 60 * 1000;

/** Intervalo mínimo entre dois avisos, para o alarme não virar ruído. */
export const ENTRE_AVISOS_MS = 60 * 60 * 1000;

export interface EstadoDaVigia {
  /** Quando a última DM de paciente foi capturada. */
  ultimaCaptura?: number;
  /** Quando o último aviso foi mandado. */
  ultimoAviso?: number;
}

export interface LeituraDaVigia {
  agora: number;
  /** Observação ligada para alguma pasta? Sem isso não há o que vigiar. */
  observando: boolean;
  /** Estamos dentro do horário em que paciente escreve? */
  noExpediente: boolean;
  estado: EstadoDaVigia;
  silencioMs?: number;
  entreAvisosMs?: number;
}

/**
 * Deve avisar agora? Devolve os minutos de silêncio quando sim.
 *
 * Fora do expediente nunca avisa: ninguém escreve, e alarme que toca à noite
 * ensina a ignorar alarme.
 */
export function avisoDeCapturaParada(
  l: LeituraDaVigia,
): { minutos: number } | undefined {
  if (!l.observando || !l.noExpediente) return undefined;
  const limite = l.silencioMs ?? SILENCIO_SUSPEITO_MS;
  const entre = l.entreAvisosMs ?? ENTRE_AVISOS_MS;
  // Sem captura nenhuma registrada, o relógio corre desde que a vigia começou:
  // quem chama passa `ultimaCaptura` no start. Sem isso não há como distinguir
  // "nunca capturou" de "capturou agora", e o estado seguro é não avisar.
  const desde = l.estado.ultimaCaptura;
  if (desde === undefined) return undefined;
  const silencio = l.agora - desde;
  if (silencio < limite) return undefined;
  const ultimo = l.estado.ultimoAviso;
  if (ultimo !== undefined && l.agora - ultimo < entre) return undefined;
  return { minutos: Math.floor(silencio / 60000) };
}

/**
 * O texto do aviso.
 *
 * ⛔ A FRASE "o sistema não sabe distinguir" SAIU em 21/12/2026, e com ela o
 * pedido para o humano ir conferir o WhatsApp à mão. O sistema sabia: a
 * `VigiaDeDescriptografia` contava, no mesmo processo, quantas mensagens
 * chegaram e quantas abriram. Ninguém tinha ligado os dois números, então o
 * alarme entregava a dúvida 11 vezes por dia e o apagão de 11/12 passou dez
 * dias sem ser lido.
 *
 * Agora o placar entra no texto quando existe, e só resta ambíguo quando é
 * mesmo ambíguo — zero chegando E zero perdendo é silêncio de verdade, e aí
 * dizer "pode ser a clínica" é honesto.
 */
export function textoDoAviso(
  minutos: number,
  placar?: { legiveis: number; perdidas: number; janelaMin: number },
): string {
  const cabeca =
    `⚠️ *Observação sem captura*\n\n` +
    `Nenhuma mensagem de paciente há *${minutos} min*, dentro do expediente.\n\n`;
  if (!placar) {
    return (
      cabeca +
      'Pode ser clínica parada ou captura quebrada — se houver conversa ' +
      'acontecendo no WhatsApp do atendimento, é a captura.'
    );
  }
  if (placar.perdidas > 0) {
    return (
      cabeca +
      `Nos últimos ${placar.janelaMin} min: *${placar.legiveis}* mensagens ` +
      `legíveis e *${placar.perdidas}* perdidas na descriptografia. ` +
      'Parte da entrada está sendo descartada — não é só clínica parada.'
    );
  }
  if (placar.legiveis > 0) {
    return (
      cabeca +
      `Nos últimos ${placar.janelaMin} min chegaram *${placar.legiveis}* ` +
      'mensagens e todas abriram: o canal está íntegro e ninguém escreveu. ' +
      'Provavelmente é a clínica, não o sistema.'
    );
  }
  // ⛔ ZERO E ZERO NÃO É SAÚDE, e por pouco eu não escrevi que era.
  //
  // A primeira versão deste texto, em 21/12/2026, dizia "o canal está íntegro"
  // para 0 legíveis e 0 perdidas. Mas esse é o placar que eu tinha acabado de
  // medir na VM durante o apagão: nenhum evento chegando, nem sucesso nem
  // falha. O socket mudo e a clínica fechada produzem o MESMO placar, e afirmar
  // saúde ali seria trocar um alarme vago por um alarme que tranquiliza errado
  // — pior que o que estava lá.
  //
  // Integridade só se afirma com `legiveis > 0`. Prova de vida é mensagem que
  // abriu, não ausência de erro.
  return (
    cabeca +
    `Nos últimos ${placar.janelaMin} min o socket não entregou evento ` +
    'nenhum — nem mensagem legível, nem falha de descriptografia. Pode ser ' +
    'clínica parada ou conexão muda; sem nada chegando não dá para separar ' +
    'as duas daqui.'
  );
}
