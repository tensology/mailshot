import express from 'express';
import multer from 'multer';

import {
    saveSendEmails,
    saveDraftEmail,
    getEmails,
    getEmailById,
    getEmailThread,
    searchEmails,
    downloadAttachment,
    downloadAllAttachments,
    toggleStarredEmail,
    toggleReadEmail,
    deleteEmails,
    moveEmailsToBin,
    restoreEmailsFromBin,
    markEmailsAsSpam,
    restoreEmailsFromSpam,
    muteEmails,
    snoozeEmails,
    wakeSnoozedEmails,
    archiveEmails,
    restoreArchivedEmails,
    sendEmail,
    syncMailbox,
    getMailboxCounts,
    startEmailReadAloud,
    deleteEmailReadAloud,
    getEmailReadAloudJob,
    streamReadAloudAudio,
    startSummarizeAllEmails,
    getSummarizeAllStatus,
    isMailTypeRoute
} from '../controller/email-controller.js';

import {
    getLabels,
    createLabel,
    updateLabel,
    deleteLabel,
    updateEmailLabels,
    getEmailLabels,
    moveEmailsToLabel,
    listLabelRules,
    createLabelRule
} from '../controller/label-controller.js';

import {
    getContacts,
    getContactById,
    createContact,
    updateContact,
    deleteContact
} from '../controller/contact-controller.js';

import {
    login,
    logout,
    getCurrentSession,
    getAuthStatus,
    changePassword
} from '../controller/auth-controller.js';

import {
    getAppSettings,
    updateGeneralSettings,
    updateAiSettings,
    updateTtsSettings,
    getTtsVoices,
    updateTtsVoice,
    fetchAiModels,
    updateTensologySettings,
    testTensologyConnection
} from '../controller/settings-controller.js';

import { requireAuth, requireAccountContext } from '../middleware/auth.js';
import { streamMailboxEvents } from '../services/mailbox-events.js';
import { serveReadAloudStream } from '../controller/read-aloud-stream-controller.js';
import {
    getDevSettings,
    updateDevSettings,
    getDevThreads,
    postDevThread,
    deleteDevThread,
    getDevMessages,
    postDevPrompt,
    postDevApply,
    getDevDiff,
    postDevDiscard,
    getDeletedDevThreads,
    restoreDevThread,
    purgeDevThread
} from '../controller/dev-agent-controller.js';

const routes = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

routes.get('/auth/status', getAuthStatus);
routes.post('/auth/login', login);
routes.get('/auth/me', getCurrentSession);
routes.post('/auth/logout', logout);
routes.get('/emails/events', streamMailboxEvents);

routes.use(requireAuth);

routes.post('/auth/change-password', changePassword);

routes.get('/dev/settings', getDevSettings);
routes.post('/dev/settings', updateDevSettings);
routes.get('/dev/threads', getDevThreads);
routes.post('/dev/threads', postDevThread);
routes.delete('/dev/threads/:id', deleteDevThread);
routes.get('/dev/threads/trash', getDeletedDevThreads);
routes.post('/dev/threads/:id/restore', restoreDevThread);
routes.delete('/dev/threads/:id/purge', purgeDevThread);
routes.get('/dev/threads/:id/messages', getDevMessages);
routes.get('/dev/threads/:id/diff', getDevDiff);
routes.post('/dev/threads/:id/apply', postDevApply);
routes.post('/dev/threads/:id/discard', postDevDiscard);
routes.post('/dev/threads/:id/prompt', upload.array('attachments', 10), requireAccountContext, postDevPrompt);

routes.post('/save', saveSendEmails);
routes.post('/send', upload.array('attachments', 10), requireAccountContext, sendEmail);
routes.post('/save-draft', upload.array('attachments', 10), requireAccountContext, saveDraftEmail);
routes.get('/emails/search', searchEmails);
routes.get('/email/:id/attachments.zip', downloadAllAttachments);
routes.get('/email/:id/attachments/:attachmentId', downloadAttachment);
routes.post('/email/:id/read-aloud', startEmailReadAloud);
routes.delete('/email/:id/read-aloud/:jobId', deleteEmailReadAloud);
routes.get('/read-aloud/audio/:filename', streamReadAloudAudio);
routes.get('/read-aloud/:jobId/stream', requireAccountContext, serveReadAloudStream);
routes.get('/read-aloud/:jobId', getEmailReadAloudJob);
routes.post('/emails/summarize-all', startSummarizeAllEmails);
routes.get('/emails/summarize-all/status', getSummarizeAllStatus);
routes.get('/email/:id/labels', getEmailLabels);
routes.post('/email/:id/labels', updateEmailLabels);
routes.get('/email/:id/thread', getEmailThread);
routes.get('/email/:id', getEmailById);
routes.get('/emails/counts', getMailboxCounts);
routes.get('/emails/:type', (request, response, next) => {
    if (!isMailTypeRoute(request.params.type)) {
        return response.status(404).json('Unknown mailbox type');
    }
    return getEmails(request, response, next);
});
routes.post('/starred', toggleStarredEmail);
routes.post('/read', toggleReadEmail);
routes.delete('/delete', deleteEmails);
routes.post('/bin', moveEmailsToBin);
routes.post('/bin/restore', restoreEmailsFromBin);
routes.post('/spam', markEmailsAsSpam);
routes.post('/spam/restore', restoreEmailsFromSpam);
routes.post('/mute', muteEmails);
routes.post('/snooze', snoozeEmails);
routes.post('/snooze/wake', wakeSnoozedEmails);
routes.post('/archive', archiveEmails);
routes.post('/archive/restore', restoreArchivedEmails);
routes.post('/move-to-label', moveEmailsToLabel);
routes.post('/sync', syncMailbox);

routes.get('/tts/voices', getTtsVoices);
routes.post('/tts/voice', updateTtsVoice);

routes.get('/settings', getAppSettings);
routes.put('/settings/general', updateGeneralSettings);
routes.put('/settings/ai', updateAiSettings);
routes.put('/settings/tts', updateTtsSettings);
routes.put('/settings/tensology', updateTensologySettings);
routes.post('/settings/tensology/test', testTensologyConnection);
routes.post('/settings/ai/models', fetchAiModels);

routes.get('/labels', getLabels);
routes.post('/labels', createLabel);
routes.put('/labels/:id', updateLabel);
routes.delete('/labels/:id', deleteLabel);
routes.get('/label-rules', listLabelRules);
routes.post('/label-rules', createLabelRule);

routes.get('/contacts', getContacts);
routes.get('/contacts/:id', getContactById);
routes.post('/contacts', createContact);
routes.put('/contacts/:id', updateContact);
routes.delete('/contacts/:id', deleteContact);

export default routes;
