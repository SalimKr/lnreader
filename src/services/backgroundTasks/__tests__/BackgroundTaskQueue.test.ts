import { DeviceEventEmitter } from 'react-native';
import NativeBackgroundTasks from '@modules/native-background-tasks';
import { setMMKVObject } from '@utils/mmkv/mmkv';
import { showToast } from '@utils/showToast';
import { askForPostNotificationsPermission } from '@utils/askForPostNoftificationsPermission';
import { BackgroundTaskQueue } from '../BackgroundTaskQueue';
import { BookSourcePause } from '../../books/errors';
import { executeBackgroundTask } from '../executeTask';
import { isOffline, observeInternet, OfflineError } from '../connectivity';

let mockStoredTasks: unknown[] = [];

jest.mock('@database/queries/ChapterQueries', () => ({
  getBookChapterIndex: async () => [{ id: 2 }, { id: 4 }],
}));

jest.mock('@modules/native-background-tasks', () => ({
  __esModule: true,
  default: {
    cancel: jest.fn().mockResolvedValue(undefined),
    complete: jest.fn(),
    enqueue: jest.fn().mockResolvedValue('native-task-1'),
    fail: jest.fn(),
    getTask: jest.fn(),
    getTasks: jest.fn().mockResolvedValue([]),
    postWarning: jest.fn(),
    pauseBookForSource: jest.fn().mockResolvedValue(true),
    updateProgress: jest.fn().mockResolvedValue(undefined),
  },
}));

jest.mock('../executeTask', () => ({
  executeBackgroundTask: jest.fn(),
}));

jest.mock('@utils/askForPostNoftificationsPermission', () => ({
  askForPostNotificationsPermission: jest.fn().mockResolvedValue(true),
}));

jest.mock('@utils/mmkv/mmkv', () => ({
  getMMKVObject: jest.fn(() => mockStoredTasks),
  setMMKVObject: jest.fn((_key: string, value: unknown[]) => {
    mockStoredTasks = value;
  }),
}));

jest.mock('@i18n/translations', () => ({
  getString: (key: string, options?: Record<string, string>) =>
    key === 'notifications.taskFailed'
      ? `Failed: ${options?.error}`
      : key === 'notifications.taskQueued'
        ? `${options?.task} queued`
        : key === 'notifications.LOCAL_RESTORE'
          ? 'Local restore'
          : key === 'notifications.DOWNLOAD_CHAPTER'
            ? 'Download'
            : key === 'common.preparing'
              ? 'Preparing'
              : 'Completed',
}));

jest.mock('@utils/showToast', () => ({
  showToast: jest.fn(),
}));

const task = {
  name: 'LOCAL_RESTORE' as const,
  data: { sourceUri: 'file://backup.zip' },
};

it('supports task runners without Android connection monitoring', async () => {
  const onChange = jest.fn();
  expect(observeInternet(onChange)).toBeUndefined();
  await expect(isOffline()).resolves.toBe(false);
  expect(onChange).not.toHaveBeenCalled();
});

describe('BackgroundTaskQueue completion notifications', () => {
  beforeEach(() => {
    mockStoredTasks = [];
    jest.clearAllMocks();
  });

  it('hands off in a background worker without prompting for permission and respects cancellation', async () => {
    const queue = new BackgroundTaskQueue();
    const target = { provider: 'gtx' as const, language: 'ar' };
    const controller = new AbortController();
    await queue.enqueueBookTranslation(
      3,
      'Book',
      target,
      undefined,
      controller.signal,
    );
    controller.abort();
    await queue.enqueueBookTranslation(
      4,
      'Other',
      target,
      undefined,
      controller.signal,
    );
    expect(askForPostNotificationsPermission).not.toHaveBeenCalled();
    expect(NativeBackgroundTasks.enqueue).toHaveBeenCalledTimes(1);
  });

  it('schedules all book chapters separately and deduplicates covered selections', async () => {
    const queue = new BackgroundTaskQueue();
    const target = { provider: 'gtx' as const, language: 'ar' };
    expect(await queue.enqueueBookTranslation(3, 'Book', target)).toBe(
      'queued',
    );
    expect(await queue.enqueueBookTranslation(3, 'Book', target, [4])).toBe(
      'duplicate',
    );
    expect(NativeBackgroundTasks.enqueue).toHaveBeenCalledTimes(1);
    const [name, body, , , , lane] = jest.mocked(NativeBackgroundTasks.enqueue)
      .mock.calls[0];
    expect(name).toBe('TRANSLATE_NOVEL');
    expect(lane).not.toBe('lnreader-background-task:task:DOWNLOAD_BOOK');
    expect(JSON.parse(body).data).toEqual({
      novelId: 3,
      novelName: 'Book',
      chapterIds: [2, 4],
      bookTarget: target,
    });
    expect(
      await queue.enqueueBookTranslation(
        3,
        'Book',
        { ...target, language: 'fr' },
        [4],
      ),
    ).toBe('queued');
  });

  it('queues only new chapters across overlapping requests for the same book and target', async () => {
    const queue = new BackgroundTaskQueue();
    const target = { provider: 'gtx' as const, language: 'ar' };
    const enqueue = jest.mocked(NativeBackgroundTasks.enqueue);
    enqueue
      .mockResolvedValueOnce('a')
      .mockResolvedValueOnce('b')
      .mockResolvedValueOnce('c');
    await queue.enqueueBookTranslation(3, 'Book', target, [1, 2]);
    await queue.enqueueBookTranslation(3, 'Book', target, [4]);
    const requested = [2, 3, 4, 5, 3];
    expect(
      await queue.enqueueBookTranslation(3, 'Book', target, requested),
    ).toBe('queued');
    expect(JSON.parse(enqueue.mock.calls[2][1]).data.chapterIds).toEqual([
      3, 5,
    ]);
    expect(requested).toEqual([2, 3, 4, 5, 3]);
    expect(
      await queue.enqueueBookTranslation(3, 'Book', target, [1, 2, 3, 4, 5]),
    ).toBe('duplicate');
    expect(enqueue).toHaveBeenCalledTimes(3);
    expect(await queue.enqueueBookTranslation(9, 'Other', target, [1, 2])).toBe(
      'queued',
    );
  });

  it('persists only one copy of an active edition and uses a separate ebook queue', async () => {
    const queue = new BackgroundTaskQueue();
    const data = {
      source: 'z-library' as const,
      key: 'a'.repeat(64),
      title: 'Book',
      id: '1',
      hash: 'abc',
    };
    const results = await Promise.all([
      queue.enqueueBook(data),
      queue.enqueueBook(data),
    ]);
    expect(results).toEqual(['queued', 'duplicate']);
    expect(NativeBackgroundTasks.enqueue).toHaveBeenCalledTimes(1);
    expect(NativeBackgroundTasks.enqueue).toHaveBeenCalledWith(
      'DOWNLOAD_BOOK',
      JSON.stringify({ name: 'DOWNLOAD_BOOK', data }),
      expect.any(String),
      expect.any(String),
      true,
      'lnreader-background-task:task:DOWNLOAD_BOOK',
    );
  });

  it('keeps a login-blocked edition paused and releases the worker instead of failing the task', async () => {
    const queue = new BackgroundTaskQueue();
    jest
      .mocked(executeBackgroundTask)
      .mockRejectedValueOnce(new BookSourcePause('Sign in'));
    await queue.run(
      'book',
      {
        name: 'DOWNLOAD_BOOK',
        data: {
          source: 'z-library',
          key: 'abc',
          id: '42',
          hash: 'test',
          title: 'Story',
        },
      },
      undefined,
      7,
    );
    expect(NativeBackgroundTasks.pauseBookForSource).toHaveBeenCalledWith(
      'book',
      'Sign in',
      7,
    );
    expect(NativeBackgroundTasks.fail).not.toHaveBeenCalled();
    expect(NativeBackgroundTasks.complete).not.toHaveBeenCalled();
    expect(queue.getSnapshot()).toMatchObject([
      {
        id: 'book',
        state: 'paused',
        meta: { isRunning: false, progressText: 'Sign in' },
      },
    ]);
  });

  it('signals active translation when its background task is cancelled', async () => {
    const queue = new BackgroundTaskQueue();
    let signal: AbortSignal | undefined;
    jest
      .mocked(executeBackgroundTask)
      .mockImplementationOnce(async (_task, _update, _enqueue, context) => {
        signal = context.signal;
        await new Promise<void>(resolve =>
          signal?.addEventListener('abort', () => resolve()),
        );
      });
    const running = queue.run('translate-1', {
      name: 'TRANSLATE_NOVEL',
      data: { novelId: 1, novelName: 'Novel', chapterIds: [1] },
    });
    expect(signal?.aborted).toBe(false);
    await queue.cancel('translate-1');
    expect(signal?.aborted).toBe(true);
    await running;
    expect(NativeBackgroundTasks.complete).not.toHaveBeenCalled();
  });

  it('passes a task-provided completion summary to the native notification', async () => {
    jest
      .mocked(executeBackgroundTask)
      .mockImplementation(async (_task, updateProgress) => {
        updateProgress(meta => ({
          ...meta,
          completionText: 'Backup restored with warnings',
        }));
      });

    await new BackgroundTaskQueue().run('restore-1', task);

    expect(NativeBackgroundTasks.complete).toHaveBeenCalledWith(
      'restore-1',
      'Backup restored with warnings',
      0,
    );
  });

  it('localizes failure text before handing it to the native notification', async () => {
    jest
      .mocked(executeBackgroundTask)
      .mockRejectedValueOnce(new Error('Invalid backup'));

    await expect(
      new BackgroundTaskQueue().run('restore-2', task),
    ).rejects.toThrow('Invalid backup');
    expect(NativeBackgroundTasks.fail).toHaveBeenCalledWith(
      'restore-2',
      'Failed: Invalid backup',
      false,
      0,
    );
  });

  it('lets work finish if Android cannot post a warning', async () => {
    jest
      .mocked(NativeBackgroundTasks.postWarning)
      .mockRejectedValueOnce(new Error('Could not post notification'));
    jest
      .mocked(executeBackgroundTask)
      .mockImplementationOnce(
        async (_task, _updateProgress, _enqueue, context) => {
          await context.postWarning('Backup warning', 'Could not copy a cover');
        },
      );

    await new BackgroundTaskQueue().run('restore-3', task);

    expect(NativeBackgroundTasks.postWarning).toHaveBeenCalledWith(
      'restore-3',
      'Backup warning',
      'Could not copy a cover',
    );
    expect(NativeBackgroundTasks.complete).toHaveBeenCalledWith(
      'restore-3',
      'Completed',
      0,
    );
    expect(NativeBackgroundTasks.fail).not.toHaveBeenCalled();
  });

  it('shows queued feedback when the task must wait in its lane', async () => {
    const downloadTask = {
      name: 'DOWNLOAD_CHAPTER' as const,
      data: {
        novelName: 'Example Novel',
        novelId: 42,
        pluginId: 'source-a',
        chapters: [{ chapterId: 7, chapterName: 'Chapter 7' }],
      },
    };
    mockStoredTasks = [
      {
        id: 'existing-task',
        task: downloadTask,
        state: 'running',
        meta: {
          name: 'Download: Example Novel',
          isRunning: true,
          progress: undefined,
          progressText: undefined,
        },
      },
    ];

    new BackgroundTaskQueue().enqueue(downloadTask);
    await Promise.resolve();
    await Promise.resolve();

    expect(NativeBackgroundTasks.enqueue).toHaveBeenCalledWith(
      downloadTask.name,
      JSON.stringify(downloadTask),
      'Download: Example Novel',
      'Chapter 7',
      true,
      'lnreader-background-task:download:source-a',
    );
    expect(showToast).toHaveBeenCalledWith('Download: Example Novel queued');
  });

  it('does not show queued feedback when the task can start immediately', async () => {
    new BackgroundTaskQueue().enqueue(task);
    await Promise.resolve();
    await Promise.resolve();

    expect(NativeBackgroundTasks.enqueue).toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('cancels only the selected task', async () => {
    mockStoredTasks = [
      {
        id: 'first',
        task,
        state: 'running',
        meta: { name: 'First', isRunning: true },
      },
      {
        id: 'second',
        task,
        state: 'queued',
        meta: { name: 'Second', isRunning: false },
      },
    ];

    await new BackgroundTaskQueue().cancel('second');

    expect(NativeBackgroundTasks.cancel).toHaveBeenCalledWith('second');
    expect(mockStoredTasks).toEqual([expect.objectContaining({ id: 'first' })]);
  });

  it('cancels an enqueue that is selected before its native id is ready', async () => {
    const queue = new BackgroundTaskQueue();
    let resolveEnqueue!: (id: string) => void;
    jest.mocked(NativeBackgroundTasks.enqueue).mockReturnValueOnce(
      new Promise(resolve => {
        resolveEnqueue = resolve;
      }),
    );

    queue.enqueue(task);
    await Promise.resolve();
    await Promise.resolve();
    const pendingId = (mockStoredTasks[0] as { id: string }).id;

    await queue.cancel(pendingId);
    resolveEnqueue('native-task-2');
    await Promise.resolve();
    await Promise.resolve();

    expect(NativeBackgroundTasks.cancel).toHaveBeenCalledWith('native-task-2');
    expect(mockStoredTasks).toEqual([]);
  });

  it('keeps progress updates scoped to concurrently running tasks', async () => {
    const firstTask = {
      name: 'LOCAL_RESTORE' as const,
      data: { sourceUri: 'file://first.zip' },
    };
    const secondTask = {
      name: 'LOCAL_RESTORE' as const,
      data: { sourceUri: 'file://second.zip' },
    };
    const resolvers: (() => void)[] = [];

    jest
      .mocked(executeBackgroundTask)
      .mockImplementation(async (runningTask, updateProgress) => {
        if (runningTask.name !== 'LOCAL_RESTORE') {
          throw new Error('Unexpected task type');
        }
        updateProgress(meta => ({
          ...meta,
          progressText: runningTask.data.sourceUri,
        }));
        await new Promise<void>(resolve => resolvers.push(resolve));
      });

    const firstRun = new BackgroundTaskQueue().run('first', firstTask);
    const secondRun = new BackgroundTaskQueue().run('second', secondTask);
    await Promise.resolve();

    expect(NativeBackgroundTasks.updateProgress).toHaveBeenCalledWith(
      'first',
      -1,
      'file://first.zip',
      0,
    );
    expect(NativeBackgroundTasks.updateProgress).toHaveBeenCalledWith(
      'second',
      -1,
      'file://second.zip',
      0,
    );

    resolvers.forEach(resolve => resolve());
    await Promise.all([firstRun, secondRun]);
  });
  it('hydrates active task payloads individually during refresh', async () => {
    const summary = {
      id: 'active-task',
      type: 'LOCAL_RESTORE',
      title: 'Restore',
      state: 'queued',
      attempt: 0,
      createdAt: 1,
      updatedAt: 1,
    };
    const activeTask = {
      ...summary,
      payload: JSON.stringify(task),
      checkpoint: undefined,
    };
    jest.mocked(NativeBackgroundTasks.getTasks).mockResolvedValue([summary]);
    jest
      .mocked(NativeBackgroundTasks.getTask)
      .mockResolvedValueOnce(activeTask);

    const queue = new BackgroundTaskQueue();
    await queue.refresh();

    expect(NativeBackgroundTasks.getTask).toHaveBeenCalledWith('active-task');
    expect(mockStoredTasks).toEqual([
      expect.objectContaining({
        id: 'active-task',
        task,
        state: 'queued',
      }),
    ]);
  });
});

describe('BackgroundTaskQueue subscriptions', () => {
  const downloadTask = {
    name: 'DOWNLOAD_CHAPTER' as const,
    data: {
      novelName: 'Example Novel',
      novelId: 42,
      pluginId: 'source-a',
      chapters: [
        { chapterId: 7, chapterName: 'Chapter 7' },
        { chapterId: 8, chapterName: 'Chapter 8' },
      ],
    },
  };

  beforeEach(() => {
    mockStoredTasks = [];
    jest.clearAllMocks();
  });

  it('keeps disconnected work queued for the same native request and completes the next attempt', async () => {
    const queue = new BackgroundTaskQueue();
    jest
      .mocked(executeBackgroundTask)
      .mockRejectedValueOnce(new OfflineError())
      .mockResolvedValueOnce(undefined);
    await queue.run('offline', downloadTask, undefined, 1);
    expect(NativeBackgroundTasks.fail).toHaveBeenCalledWith(
      'offline',
      expect.any(String),
      true,
      1,
    );
    expect(NativeBackgroundTasks.complete).not.toHaveBeenCalled();
    expect(queue.getSnapshot()[0]).toMatchObject({
      id: 'offline',
      state: 'queued',
      meta: { isRunning: false },
    });
    await queue.run('offline', downloadTask, 'saved', 2);
    expect(NativeBackgroundTasks.complete).toHaveBeenCalledWith(
      'offline',
      'Completed',
      2,
    );
    expect(queue.getSnapshot()).toEqual([]);
    expect(NativeBackgroundTasks.enqueue).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent automatic requests and avoids a queued toast', async () => {
    const queue = new BackgroundTaskQueue();
    const novel = { id: 42, pluginId: 'source-a', name: 'Example Novel' };
    const chapter = { id: 7, name: 'Chapter 7' };
    await Promise.all([
      queue.enqueueNextTranslation(novel, chapter),
      queue.enqueueNextTranslation(novel, chapter),
    ]);
    expect(NativeBackgroundTasks.enqueue).toHaveBeenCalledTimes(1);
    expect(queue.getSnapshot()[0].task).toEqual({
      name: 'DOWNLOAD_CHAPTER',
      data: {
        ...downloadTask.data,
        readAhead: true,
        chapters: [downloadTask.data.chapters[0]],
      },
    });
    expect(showToast).not.toHaveBeenCalled();
  });

  it('does not enqueue another chapter behind its own download or a paused batch', async () => {
    const novel = { id: 42, pluginId: 'source-a', name: 'Example Novel' };
    for (const state of ['running', 'paused']) {
      mockStoredTasks = [
        {
          id: 'existing',
          task: downloadTask,
          state,
          meta: { downloadedCount: 2 },
        },
      ];
      const queue = new BackgroundTaskQueue();
      await queue.enqueueNextTranslation(novel, {
        id: state === 'running' ? 7 : 9,
        name: 'Next',
      });
    }
    expect(NativeBackgroundTasks.enqueue).not.toHaveBeenCalled();
  });

  it('notifies subscribers of progress without persisting or rebuilding the download index', async () => {
    const queue = new BackgroundTaskQueue();
    const listener = jest.fn();
    const snapshots: unknown[] = [];
    const downloadIndexes: unknown[] = [];
    let finishTask!: () => void;

    jest
      .mocked(executeBackgroundTask)
      .mockImplementation(async (_task, updateProgress) => {
        snapshots.push(queue.getSnapshot());
        downloadIndexes.push(queue.getDownloadIndex());
        jest.mocked(setMMKVObject).mockClear();
        listener.mockClear();

        updateProgress(meta => ({
          ...meta,
          progress: 0,
          progressText: '1/2 · Chapter 7',
        }));

        expect(listener).toHaveBeenCalledTimes(1);
        expect(setMMKVObject).not.toHaveBeenCalled();
        snapshots.push(queue.getSnapshot());
        downloadIndexes.push(queue.getDownloadIndex());
        await new Promise<void>(resolve => {
          finishTask = resolve;
        });
      });

    queue.subscribe(listener);
    const run = queue.run('download-1', downloadTask);
    await Promise.resolve();

    expect(snapshots[1]).not.toBe(snapshots[0]);
    expect(snapshots[1]).toEqual([
      expect.objectContaining({
        id: 'download-1',
        meta: expect.objectContaining({ progressText: '1/2 · Chapter 7' }),
      }),
    ]);
    expect(downloadIndexes[1]).toBe(downloadIndexes[0]);
    expect(queue.getDownloadIndex()).toEqual({
      chapterIds: new Set([7, 8]),
      novelIds: new Set([42]),
    });

    finishTask();
    await run;

    expect(queue.getDownloadIndex()).toEqual({
      chapterIds: new Set(),
      novelIds: new Set(),
    });
    expect(mockStoredTasks).toEqual([]);
  });

  it('stops the old download on a worker interruption and ignores late callbacks after restart', async () => {
    const queue = new BackgroundTaskQueue();
    let settle!: () => void;
    let signal: AbortSignal | undefined;
    jest
      .mocked(executeBackgroundTask)
      .mockImplementationOnce(async (_task, _meta, _enqueue, context) => {
        signal = context.signal;
        await new Promise<void>(resolve => {
          settle = resolve;
        });
      })
      .mockResolvedValueOnce(undefined);
    const old = queue.run('retry-test', downloadTask, undefined, 1);
    DeviceEventEmitter.emit('LNReaderTaskInterrupted', {
      taskId: 'retry-test',
      action: 'retry',
      attempt: 1,
    });
    expect(signal?.aborted).toBe(true);
    await queue.run('retry-test', downloadTask, 'checkpoint', 2);
    settle();
    await old;
    expect(NativeBackgroundTasks.complete).toHaveBeenCalledTimes(1);
    expect(NativeBackgroundTasks.complete).toHaveBeenCalledWith(
      'retry-test',
      'Completed',
      2,
    );
    expect(NativeBackgroundTasks.fail).not.toHaveBeenCalled();
  });

  it('drops chapters from the download index as soon as the task processes them', async () => {
    const queue = new BackgroundTaskQueue();
    const downloadIndexes: unknown[] = [];
    let finishTask!: () => void;

    jest
      .mocked(executeBackgroundTask)
      .mockImplementation(async (_task, updateProgress) => {
        updateProgress(meta => ({ ...meta, progress: 0 }));
        downloadIndexes.push(queue.getDownloadIndex());
        updateProgress(meta => ({ ...meta, progress: 0.5 }));
        downloadIndexes.push(queue.getDownloadIndex());
        await new Promise<void>(resolve => {
          finishTask = resolve;
        });
      });

    const run = queue.run('download-1', downloadTask);
    await Promise.resolve();

    expect(downloadIndexes).toEqual([
      { chapterIds: new Set([7, 8]), novelIds: new Set([42]) },
      { chapterIds: new Set([8]), novelIds: new Set([42]) },
    ]);

    finishTask();
    await run;
  });

  it('stops notifying a listener once it unsubscribes', async () => {
    const queue = new BackgroundTaskQueue();
    const listener = jest.fn();
    jest.mocked(executeBackgroundTask).mockResolvedValue(undefined);

    queue.subscribe(listener)();
    await queue.run('restore-1', task);

    expect(listener).not.toHaveBeenCalled();
  });
});
