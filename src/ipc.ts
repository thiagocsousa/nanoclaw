import fs from 'fs';
import path from 'path';

import { CronExpressionParser } from 'cron-parser';

import { DATA_DIR, GROUPS_DIR, IPC_POLL_INTERVAL, TIMEZONE } from './config.js';
import { AvailableGroup } from './container-runner.js';
import { createTask, deleteTask, getTaskById, updateTask } from './db.js';
import { isValidGroupFolder } from './group-folder.js';
import { logger } from './logger.js';
import { parseNaiveInZone } from './timezone.js';
import { RegisteredGroup, ResultadoDoEnvio } from './types.js';

export interface IpcDeps {
  sendMessage: (
    jid: string,
    text: string,
    groupFolder?: string,
  ) => Promise<ResultadoDoEnvio>;
  /**
   * Avisa o host que um PIPELINE falou com este chat.
   *
   * ⛔ A origem existe aqui (`data.origin`) e se perdia na gravação: a tabela
   * `messages` não tem coluna para ela. Sem isto o host não consegue saber que
   * um "SIM" é resposta ao lembrete das 15h, e produz "Só um instante." — 24
   * das 55 entradas da fila em 22/10/2026. Ver `docs/RESPOSTA-A-PIPELINE.md`.
   */
  registraPipeline?: (chatJid: string, origin: string) => void;
  sendImage: (
    jid: string,
    imagePath: string,
    caption?: string,
  ) => Promise<void>;
  sendDocument: (
    jid: string,
    filePath: string,
    fileName?: string,
    caption?: string,
    groupFolder?: string,
  ) => Promise<void>;
  registeredGroups: () => Record<string, RegisteredGroup>;
  registerGroup: (jid: string, group: RegisteredGroup) => void;
  syncGroups: (force: boolean) => Promise<void>;
  getAvailableGroups: () => AvailableGroup[];
  writeGroupsSnapshot: (
    groupFolder: string,
    isMain: boolean,
    availableGroups: AvailableGroup[],
    registeredJids: Set<string>,
  ) => void;
  onTasksChanged: () => void;
}

// Trava dura: nenhum envio 1:1 pode sair do grupo do atendimento sem vir de um
// dos scripts de texto fixo abaixo. O agente NUNCA fala com paciente — nem se o
// paciente chamar por ele. Um IPC escrito por um turno de agente não tem
// "origin" e é bloqueado aqui, antes de qualquer envio.
//
// Mensagens pro GRUPO (@g.us) e pra qualquer chat JÁ REGISTRADO (Thiago, Marina)
// não passam por esta trava — só DM pra número não registrado (= paciente).
const DM_GATED_FOLDERS = new Set(['whatsapp_atendimento-dra-marina']);
export const DM_ALLOWED_ORIGINS = new Set([
  'send_reminder', // lembrete de consulta (template fixo)
  'lembrete_autoreply', // auto-resposta ao lembrete (template fixo)
  'send_nota', // DANFSE da NFS-e (template fixo)
  // ⚠️ Estes dois moram em `whatsapp_marina` e escrevem com `groupFolder` do
  // atendimento. Até 22/10/2026 passavam por NÃO serem gateados (o gate olha a
  // pasta de origem do arquivo); agora passam por serem AUTORIZADOS, que é
  // diferente — mover o script de pasta deixa de quebrá-los.
  'send_avaliacao', // pedido de avaliação no Google (template fixo)
  'send_retorno', // lembrete de 1 ano de consulta (template fixo)
  // Orientação PRÉ-operatória, UMA por cirurgia (template fixo da médica).
  // ⛔ O texto é o PDF da Dra. Marina, em `textos_pre_op.py` — nenhum modelo
  // gera conteúdo nesse caminho. É a primeira origem cujo destinatário vai
  // passar por procedimento cirúrgico, então o script recusa cirurgia sem
  // texto cadastrado (LASIK hoje) em vez de mandar o texto parecido.
  'send_pre_op',
  // Orientação PÓS-operatória, na noite da cirurgia (template fixo da médica).
  // ⛔ Só catarata tem texto; PRK e LASIK são recusados pelo script em vez de
  // receberem o texto parecido — recuperações diferentes.
  'send_pos_op',
  // Felicitação de aniversário (template fixo, sem chamada para ação).
  // ⚠️ Esta é a primeira origem cuja lista de destinatários NÃO nasce de um
  // atendimento marcado: ela vem de uma consulta por data de nascimento. Quem
  // decide quem recebe é `aniversario_coletar.py`, e as travas dele (maior de
  // idade, atendimento recente, um envio por aparelho, lista de exclusão
  // mantida à mão) são parte da autorização, não um detalhe do script.
  'send_aniversario',
]);

function patientDmBlocked(
  sourceGroup: string,
  chatJid: string,
  origin: unknown,
  isRegisteredChat: boolean,
): boolean {
  if (!DM_GATED_FOLDERS.has(sourceGroup)) return false;
  if (!chatJid.endsWith('@s.whatsapp.net')) return false;
  if (isRegisteredChat) return false;
  return !(typeof origin === 'string' && DM_ALLOWED_ORIGINS.has(origin));
}

let ipcWatcherRunning = false;

export function startIpcWatcher(deps: IpcDeps): void {
  if (ipcWatcherRunning) {
    logger.debug('IPC watcher already running, skipping duplicate start');
    return;
  }
  ipcWatcherRunning = true;

  const ipcBaseDir = path.join(DATA_DIR, 'ipc');
  fs.mkdirSync(ipcBaseDir, { recursive: true });

  const processIpcFiles = async () => {
    // Scan all group IPC directories (identity determined by directory)
    let groupFolders: string[];
    try {
      groupFolders = fs.readdirSync(ipcBaseDir).filter((f) => {
        const stat = fs.statSync(path.join(ipcBaseDir, f));
        return stat.isDirectory() && f !== 'errors';
      });
    } catch (err) {
      logger.error({ err }, 'Error reading IPC base directory');
      setTimeout(processIpcFiles, IPC_POLL_INTERVAL);
      return;
    }

    const registeredGroups = deps.registeredGroups();

    // Build folder→isMain lookup and registered-folder set from registered groups
    const folderIsMain = new Map<string, boolean>();
    const registeredFolders = new Set<string>();
    for (const group of Object.values(registeredGroups)) {
      if (group.isMain) folderIsMain.set(group.folder, true);
      registeredFolders.add(group.folder);
    }

    for (const sourceGroup of groupFolders) {
      const isMain = folderIsMain.get(sourceGroup) === true;
      const messagesDir = path.join(ipcBaseDir, sourceGroup, 'messages');
      const tasksDir = path.join(ipcBaseDir, sourceGroup, 'tasks');

      // Process messages from this group's IPC directory
      try {
        if (fs.existsSync(messagesDir)) {
          const messageFiles = fs
            .readdirSync(messagesDir)
            .filter((f) => f.endsWith('.json'));
          for (const file of messageFiles) {
            const filePath = path.join(messagesDir, file);
            try {
              const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
              if (data.type === 'message' && data.chatJid && data.text) {
                // Authorization: verify this group can send to this chatJid
                const targetGroup = registeredGroups[data.chatJid];
                if (
                  patientDmBlocked(
                    sourceGroup,
                    data.chatJid as string,
                    data.origin,
                    Boolean(targetGroup),
                  )
                ) {
                  logger.error(
                    {
                      chatJid: data.chatJid,
                      sourceGroup,
                      origin: data.origin ?? null,
                      preview: (data.text as string).slice(0, 200),
                    },
                    'BLOQUEADO: tentativa de mensagem a paciente sem origin de script',
                  );
                  fs.unlinkSync(filePath);
                  continue;
                }
                if (
                  isMain ||
                  targetGroup?.isMain === true ||
                  (targetGroup && targetGroup.folder === sourceGroup) ||
                  (registeredFolders.has(sourceGroup) &&
                    (data.chatJid as string).endsWith('@s.whatsapp.net'))
                ) {
                  const resultado = await deps.sendMessage(
                    data.chatJid,
                    data.text,
                    data.groupFolder as string | undefined,
                  );
                  // ⛔ A janela de supressão só é armada quando a mensagem
                  // SAIU. Antes era armada logo depois do `await`, e o envio
                  // resolve igual quando a política recusa e quando a mensagem
                  // fica na fila da reconexão: um lembrete que nunca chegou
                  // deixava até 36h em que um "sim" legítimo do paciente — a
                  // uma pergunta da secretária, por exemplo — era descartado
                  // como eco. Suprimir sem causa é o erro caro; deixar de
                  // suprimir é ruído.
                  if (typeof data.origin === 'string' && data.origin) {
                    if (resultado === 'enviado') {
                      deps.registraPipeline?.(
                        data.chatJid as string,
                        data.origin,
                      );
                    } else {
                      logger.warn(
                        {
                          chatJid: data.chatJid,
                          origin: data.origin,
                          resultado,
                        },
                        'pipeline não saiu: supressão de resposta NÃO armada',
                      );
                    }
                  }
                  logger.info(
                    {
                      chatJid: data.chatJid,
                      sourceGroup,
                      origin: data.origin ?? null,
                    },
                    'IPC message sent',
                  );
                } else {
                  logger.warn(
                    { chatJid: data.chatJid, sourceGroup },
                    'Unauthorized IPC message attempt blocked',
                  );
                }
              } else if (
                data.type === 'image' &&
                data.chatJid &&
                data.imagePath
              ) {
                const targetGroup = registeredGroups[data.chatJid];
                if (
                  patientDmBlocked(
                    sourceGroup,
                    data.chatJid as string,
                    data.origin,
                    Boolean(targetGroup),
                  )
                ) {
                  logger.error(
                    {
                      chatJid: data.chatJid,
                      sourceGroup,
                      origin: data.origin ?? null,
                      imagePath: data.imagePath,
                    },
                    'BLOQUEADO: tentativa de imagem a paciente sem origin de script',
                  );
                  fs.unlinkSync(filePath);
                  continue;
                }
                if (
                  isMain ||
                  targetGroup?.isMain === true ||
                  (targetGroup && targetGroup.folder === sourceGroup) ||
                  (registeredFolders.has(sourceGroup) &&
                    (data.chatJid as string).endsWith('@s.whatsapp.net'))
                ) {
                  // Resolve container path /workspace/group/... → host path
                  const hostPath = (data.imagePath as string).startsWith(
                    '/workspace/group/',
                  )
                    ? path.join(
                        GROUPS_DIR,
                        sourceGroup,
                        (data.imagePath as string).slice(
                          '/workspace/group/'.length,
                        ),
                      )
                    : (data.imagePath as string);
                  await deps.sendImage(
                    data.chatJid,
                    hostPath,
                    data.caption as string | undefined,
                  );
                  logger.info(
                    { chatJid: data.chatJid, sourceGroup, hostPath },
                    'IPC image sent',
                  );
                } else {
                  logger.warn(
                    { chatJid: data.chatJid, sourceGroup },
                    'Unauthorized IPC image attempt blocked',
                  );
                }
              } else if (
                data.type === 'document' &&
                data.chatJid &&
                data.filePath
              ) {
                const targetGroup = registeredGroups[data.chatJid];
                if (
                  patientDmBlocked(
                    sourceGroup,
                    data.chatJid as string,
                    data.origin,
                    Boolean(targetGroup),
                  )
                ) {
                  logger.error(
                    {
                      chatJid: data.chatJid,
                      sourceGroup,
                      origin: data.origin ?? null,
                      filePath: data.filePath,
                    },
                    'BLOQUEADO: tentativa de documento a paciente sem origin de script',
                  );
                  fs.unlinkSync(filePath);
                  continue;
                }
                if (
                  isMain ||
                  targetGroup?.isMain === true ||
                  (targetGroup && targetGroup.folder === sourceGroup) ||
                  (registeredFolders.has(sourceGroup) &&
                    (data.chatJid as string).endsWith('@s.whatsapp.net'))
                ) {
                  // Resolve container path /workspace/group/... → host path
                  const hostPath = (data.filePath as string).startsWith(
                    '/workspace/group/',
                  )
                    ? path.join(
                        GROUPS_DIR,
                        sourceGroup,
                        (data.filePath as string).slice(
                          '/workspace/group/'.length,
                        ),
                      )
                    : (data.filePath as string);
                  await deps.sendDocument(
                    data.chatJid,
                    hostPath,
                    data.fileName as string | undefined,
                    data.caption as string | undefined,
                    data.groupFolder as string | undefined,
                  );
                  logger.info(
                    { chatJid: data.chatJid, sourceGroup, hostPath },
                    'IPC document sent',
                  );
                } else {
                  logger.warn(
                    { chatJid: data.chatJid, sourceGroup },
                    'Unauthorized IPC document attempt blocked',
                  );
                }
              }
              fs.unlinkSync(filePath);
            } catch (err) {
              logger.error(
                { file, sourceGroup, err },
                'Error processing IPC message',
              );
              const errorDir = path.join(ipcBaseDir, 'errors');
              fs.mkdirSync(errorDir, { recursive: true });
              fs.renameSync(
                filePath,
                path.join(errorDir, `${sourceGroup}-${file}`),
              );
            }
          }
        }
      } catch (err) {
        logger.error(
          { err, sourceGroup },
          'Error reading IPC messages directory',
        );
      }

      // Process tasks from this group's IPC directory
      try {
        if (fs.existsSync(tasksDir)) {
          const taskFiles = fs
            .readdirSync(tasksDir)
            .filter((f) => f.endsWith('.json'));
          for (const file of taskFiles) {
            const filePath = path.join(tasksDir, file);
            try {
              const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
              // Pass source group identity to processTaskIpc for authorization
              await processTaskIpc(data, sourceGroup, isMain, deps);
              fs.unlinkSync(filePath);
            } catch (err) {
              logger.error(
                { file, sourceGroup, err },
                'Error processing IPC task',
              );
              const errorDir = path.join(ipcBaseDir, 'errors');
              fs.mkdirSync(errorDir, { recursive: true });
              fs.renameSync(
                filePath,
                path.join(errorDir, `${sourceGroup}-${file}`),
              );
            }
          }
        }
      } catch (err) {
        logger.error({ err, sourceGroup }, 'Error reading IPC tasks directory');
      }
    }

    setTimeout(processIpcFiles, IPC_POLL_INTERVAL);
  };

  processIpcFiles();
  logger.info('IPC watcher started (per-group namespaces)');
}

export async function processTaskIpc(
  data: {
    type: string;
    taskId?: string;
    prompt?: string;
    approval_jid?: string;
    schedule_type?: string;
    schedule_value?: string;
    context_mode?: string;
    script?: string;
    groupFolder?: string;
    chatJid?: string;
    targetJid?: string;
    // For register_group
    jid?: string;
    name?: string;
    folder?: string;
    trigger?: string;
    requiresTrigger?: boolean;
    containerConfig?: RegisteredGroup['containerConfig'];
  },
  sourceGroup: string, // Verified identity from IPC directory
  isMain: boolean, // Verified from directory path
  deps: IpcDeps,
): Promise<void> {
  const registeredGroups = deps.registeredGroups();

  switch (data.type) {
    case 'schedule_task':
      if (
        data.prompt &&
        data.schedule_type &&
        data.schedule_value &&
        data.targetJid
      ) {
        // Resolve the target group from JID
        const targetJid = data.targetJid as string;
        const targetGroupEntry = registeredGroups[targetJid];

        if (!targetGroupEntry) {
          logger.warn(
            { targetJid },
            'Cannot schedule task: target group not registered',
          );
          break;
        }

        const targetFolder = targetGroupEntry.folder;

        // Authorization: non-main groups can only schedule for themselves
        if (!isMain && targetFolder !== sourceGroup) {
          logger.warn(
            { sourceGroup, targetFolder },
            'Unauthorized schedule_task attempt blocked',
          );
          break;
        }

        const scheduleType = data.schedule_type as 'cron' | 'interval' | 'once';

        let nextRun: string | null = null;
        if (scheduleType === 'cron') {
          try {
            const interval = CronExpressionParser.parse(data.schedule_value, {
              tz: TIMEZONE,
            });
            nextRun = interval.next().toISOString();
          } catch {
            logger.warn(
              { scheduleValue: data.schedule_value },
              'Invalid cron expression',
            );
            break;
          }
        } else if (scheduleType === 'interval') {
          const ms = parseInt(data.schedule_value, 10);
          if (isNaN(ms) || ms <= 0) {
            logger.warn(
              { scheduleValue: data.schedule_value },
              'Invalid interval',
            );
            break;
          }
          nextRun = new Date(Date.now() + ms).toISOString();
        } else if (scheduleType === 'once') {
          // ⛔ `new Date(valor)` AQUI era o bug que matou o escalonamento de
          // TODOS os pipelines da clínica. Sem designador de fuso, o Node usa o
          // fuso do processo, e a VM roda em UTC — então "15:04" (Teresina)
          // virava 15:04Z, três horas no passado, e a varredura seguinte
          // disparava a fila inteira em segundos. Ver `parseNaiveInZone`.
          const date = parseNaiveInZone(data.schedule_value, TIMEZONE);
          if (!date) {
            logger.warn(
              { scheduleValue: data.schedule_value },
              'Invalid timestamp',
            );
            break;
          }
          nextRun = date.toISOString();
        }

        const taskId =
          data.taskId ||
          `task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const contextMode =
          data.context_mode === 'group' || data.context_mode === 'isolated'
            ? data.context_mode
            : 'isolated';
        createTask({
          id: taskId,
          group_folder: targetFolder,
          chat_jid: targetJid,
          prompt: data.prompt,
          script: data.script || null,
          schedule_type: scheduleType,
          schedule_value: data.schedule_value,
          context_mode: contextMode,
          next_run: nextRun,
          status: 'active',
          created_at: new Date().toISOString(),
        });
        logger.info(
          { taskId, sourceGroup, targetFolder, contextMode },
          'Task created via IPC',
        );
        deps.onTasksChanged();
      }
      break;

    case 'pause_task':
      if (data.taskId) {
        const task = getTaskById(data.taskId);
        if (task && (isMain || task.group_folder === sourceGroup)) {
          updateTask(data.taskId, { status: 'paused' });
          logger.info(
            { taskId: data.taskId, sourceGroup },
            'Task paused via IPC',
          );
          deps.onTasksChanged();
        } else {
          logger.warn(
            { taskId: data.taskId, sourceGroup },
            'Unauthorized task pause attempt',
          );
        }
      }
      break;

    case 'resume_task':
      if (data.taskId) {
        const task = getTaskById(data.taskId);
        if (task && (isMain || task.group_folder === sourceGroup)) {
          updateTask(data.taskId, { status: 'active' });
          logger.info(
            { taskId: data.taskId, sourceGroup },
            'Task resumed via IPC',
          );
          deps.onTasksChanged();
        } else {
          logger.warn(
            { taskId: data.taskId, sourceGroup },
            'Unauthorized task resume attempt',
          );
        }
      }
      break;

    case 'cancel_task':
      if (data.taskId) {
        const task = getTaskById(data.taskId);
        if (task && (isMain || task.group_folder === sourceGroup)) {
          deleteTask(data.taskId);
          logger.info(
            { taskId: data.taskId, sourceGroup },
            'Task cancelled via IPC',
          );
          deps.onTasksChanged();
        } else {
          logger.warn(
            { taskId: data.taskId, sourceGroup },
            'Unauthorized task cancel attempt',
          );
        }
      }
      break;

    case 'update_task':
      if (data.taskId) {
        const task = getTaskById(data.taskId);
        if (!task) {
          logger.warn(
            { taskId: data.taskId, sourceGroup },
            'Task not found for update',
          );
          break;
        }
        if (!isMain && task.group_folder !== sourceGroup) {
          logger.warn(
            { taskId: data.taskId, sourceGroup },
            'Unauthorized task update attempt',
          );
          break;
        }

        const updates: Parameters<typeof updateTask>[1] = {};
        if (data.prompt !== undefined) updates.prompt = data.prompt;
        if (data.script !== undefined) updates.script = data.script || null;
        if (data.approval_jid !== undefined)
          updates.approval_jid = data.approval_jid || null;
        if (data.schedule_type !== undefined)
          updates.schedule_type = data.schedule_type as
            | 'cron'
            | 'interval'
            | 'once';
        if (data.schedule_value !== undefined)
          updates.schedule_value = data.schedule_value;

        // Recompute next_run if schedule changed
        if (data.schedule_type || data.schedule_value) {
          const updatedTask = {
            ...task,
            ...updates,
          };
          if (updatedTask.schedule_type === 'cron') {
            try {
              const interval = CronExpressionParser.parse(
                updatedTask.schedule_value,
                { tz: TIMEZONE },
              );
              updates.next_run = interval.next().toISOString();
            } catch {
              logger.warn(
                { taskId: data.taskId, value: updatedTask.schedule_value },
                'Invalid cron in task update',
              );
              break;
            }
          } else if (updatedTask.schedule_type === 'interval') {
            const ms = parseInt(updatedTask.schedule_value, 10);
            if (!isNaN(ms) && ms > 0) {
              updates.next_run = new Date(Date.now() + ms).toISOString();
            }
          }
        }

        updateTask(data.taskId, updates);
        logger.info(
          { taskId: data.taskId, sourceGroup, updates },
          'Task updated via IPC',
        );
        deps.onTasksChanged();
      }
      break;

    case 'refresh_groups':
      // Only main group can request a refresh
      if (isMain) {
        logger.info(
          { sourceGroup },
          'Group metadata refresh requested via IPC',
        );
        await deps.syncGroups(true);
        // Write updated snapshot immediately
        const availableGroups = deps.getAvailableGroups();
        deps.writeGroupsSnapshot(
          sourceGroup,
          true,
          availableGroups,
          new Set(Object.keys(registeredGroups)),
        );
      } else {
        logger.warn(
          { sourceGroup },
          'Unauthorized refresh_groups attempt blocked',
        );
      }
      break;

    case 'register_group':
      // Only main group can register new groups
      if (!isMain) {
        logger.warn(
          { sourceGroup },
          'Unauthorized register_group attempt blocked',
        );
        break;
      }
      if (data.jid && data.name && data.folder && data.trigger) {
        if (!isValidGroupFolder(data.folder)) {
          logger.warn(
            { sourceGroup, folder: data.folder },
            'Invalid register_group request - unsafe folder name',
          );
          break;
        }
        // Defense in depth: agent cannot set isMain via IPC.
        // Preserve isMain from the existing registration so IPC config
        // updates (e.g. adding additionalMounts) don't strip the flag.
        const existingGroup = registeredGroups[data.jid];
        deps.registerGroup(data.jid, {
          name: data.name,
          folder: data.folder,
          trigger: data.trigger,
          added_at: new Date().toISOString(),
          containerConfig: data.containerConfig,
          requiresTrigger: data.requiresTrigger,
          isMain: existingGroup?.isMain,
        });
      } else {
        logger.warn(
          { data },
          'Invalid register_group request - missing required fields',
        );
      }
      break;

    default:
      logger.warn({ type: data.type }, 'Unknown IPC task type');
  }
}
