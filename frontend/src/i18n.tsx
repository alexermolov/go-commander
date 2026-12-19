// Lightweight internationalization without external dependencies.
//
// Placeholders use the `{name}` form and are substituted from the params
// object passed to `t`. Pluralized messages live in a separate dictionary and
// are selected with `Intl.PluralRules`, so both Russian and English get the
// correct word forms.

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export type Language = 'ru' | 'en';

export interface LanguageOption {
  code: Language;
  label: string;
  locale: string;
}

export const LANGUAGES: LanguageOption[] = [
  { code: 'ru', label: 'Русский', locale: 'ru-RU' },
  { code: 'en', label: 'English', locale: 'en-US' },
];

const LOCALE_BY_LANG: Record<Language, string> = {
  ru: 'ru-RU',
  en: 'en-US',
};

// ------------------------------------------------------------------ messages

const ruStrings = {
  'app.language': 'Язык',
  'app.commands': 'Команды',

  'palette.placeholder': 'Команда или поиск…',
  'palette.empty': 'Ничего не найдено',
  'palette.hint': '↑↓ — выбор · Enter — выполнить · Esc — закрыть',
  'palette.current': 'текущий',
  'palette.group.navigation': 'Навигация',
  'palette.group.tabs': 'Вкладки',
  'palette.group.files': 'Файлы',
  'palette.group.view': 'Просмотр',
  'palette.group.bookmarks': 'Закладки',
  'palette.group.lang': 'Язык',
  'palette.group.theme': 'Тема',

  'cmd.goUp': 'Перейти в родительскую папку',
  'cmd.editPath': 'Перейти к пути…',
  'cmd.switchPanel': 'Сменить активную панель',
  'cmd.focusLeft': 'Фокус на левую панель',
  'cmd.focusRight': 'Фокус на правую панель',
  'cmd.refresh': 'Обновить активную панель',
  'cmd.refreshBoth': 'Обновить обе панели',
  'cmd.find': 'Найти файлы',
  'cmd.drivesLeft': 'Открыть диски (левая панель)',
  'cmd.drivesRight': 'Открыть диски (правая панель)',
  'cmd.newTab': 'Новая вкладка',
  'cmd.closeTab': 'Закрыть вкладку',
  'cmd.nextTab': 'Следующая вкладка',
  'cmd.prevTab': 'Предыдущая вкладка',
  'cmd.view': 'Просмотр файла',
  'cmd.edit': 'Редактировать файл',
  'cmd.copy': 'Копировать в другую панель',
  'cmd.move': 'Переместить в другую панель',
  'cmd.archive': 'Упаковать в архив…',
  'cmd.extractAll': 'Извлечь архив в папку…',
  'cmd.extractHere': 'Извлечь архив сюда…',
  'cmd.newFolder': 'Новая папка',
  'cmd.newFile': 'Новый файл',
  'cmd.rename': 'Переименовать',
  'cmd.bulkRename': 'Массовое переименование…',
  'cmd.delete': 'Удалить',
  'cmd.selectAll': 'Выделить всё',
  'cmd.clearSelection': 'Снять выделение',
  'cmd.sortName': 'Сортировать по имени',
  'cmd.sortExt': 'Сортировать по расширению',
  'cmd.sortSize': 'Сортировать по размеру',
  'cmd.sortDate': 'Сортировать по дате',
  'cmd.showBookmarks': 'Показать закладки',
  'cmd.addBookmark': 'Добавить текущую папку в закладки',
  'cmd.networkLocations': 'Сетевые размещения…',
  'cmd.contextMenu': 'Контекстное меню Windows',
  'cmd.langRu': 'Язык: Русский',
  'cmd.langEn': 'Язык: English',
  'cmd.toggleTerminal': 'Показать или скрыть терминал',
  'cmd.terminalHere': 'Терминал в текущей папке',
  'cmd.properties': 'Свойства / размер…',
  'cmd.copyPath': 'Копировать путь',
  'cmd.copyName': 'Копировать имя',
  'cmd.calcSize': 'Подсчитать размер',
  'cmd.toggleHidden': 'Показать/скрыть скрытые файлы',
  'cmd.selectForCompare': 'Выбрать для сравнения',
  'cmd.compareForSelected': 'Сравнить с выбранным',
  'cmd.syncDirs': 'Синхронизировать каталоги (новые/более новые)',
  'cmd.compareDirs': 'Сравнить каталоги',
  'cmd.toggleHighlightNew': 'Подсвечивать новые элементы',
  'cmd.setNewItemHours': 'Время подсветки новых элементов…',

  'theme.slate': 'Тема: Сланец (по умолчанию)',
  'theme.totalcmd': 'Тема: Total Commander',
  'theme.midnight': 'Тема: Полночь (OLED)',

  'common.cancel': 'Отмена',
  'common.close': 'Закрыть',
  'common.create': 'Создать',
  'common.ok': 'ОК',
  'common.rename': 'Переименовать',
  'common.save': 'Сохранить',

  'dialog.newItemHours.title': 'Время подсветки',
  'dialog.newItemHours.label': 'Часов (по умолчанию 24)',

  'dialog.newFolder.title': 'Новая папка',
  'dialog.newFolder.label': 'Имя папки',
  'dialog.newFile.title': 'Новый файл',
  'dialog.newFile.label': 'Имя файла',
  'dialog.rename.title': 'Переименование',
  'dialog.rename.label': 'Новое имя',
  'dialog.bulkRename.title': 'Массовое переименование',
  'dialog.bulkRename.find': 'Найти',
  'dialog.bulkRename.replace': 'Заменить',
  'dialog.bulkRename.mask': 'Шаблон имени',
  'dialog.bulkRename.maskHint': 'Токены: {name} — имя без расширения, {ext} — расширение, {n} — счётчик. Пустой шаблон — только замена.',
  'dialog.bulkRename.caseSensitive': 'Учитывать регистр',
  'dialog.bulkRename.start': 'Счётчик с',
  'dialog.bulkRename.digits': 'Цифр',
  'dialog.bulkRename.noChanges': 'Нет изменений',
  'dialog.bulkRename.invalid': 'Есть пустые имена или дубликаты — исправьте шаблон.',
  'dialog.bulkRename.apply': 'Переименовать ({n})',
  'dialog.defaultNewFolder': 'Новая папка',
  'dialog.defaultNewFile': 'Новый файл.txt',
  'dialog.archivePath': 'Путь к архиву',
  'dialog.enterArchiveName': 'Введите имя архива',
  'dialog.saveAs.title': 'Сохранить как',
  'dialog.saveAs.copyTitle': 'Сохранить копию',
  'dialog.saveAs.label': 'Путь для сохранения',
  'dialog.saveAs.empty': 'Укажите путь для сохранения',
  'dialog.saveAs.virtualDest': 'Нельзя сохранить внутрь архива',
  'dialog.saveAs.overwrite': 'Файл уже существует. Перезаписать?',
  'dialog.properties.title': 'Свойства',
  'props.type': 'Тип',
  'props.typeFile': 'Файл',
  'props.typeFolder': 'Папка',
  'props.typeArchive': 'Архив',
  'props.path': 'Путь',
  'props.size': 'Размер',
  'props.contents': 'Содержимое',
  'props.modified': 'Изменён',
  'props.attributes': 'Атрибуты',
  'props.permissions': 'Права',
  'props.inArchive': 'Внутри архива',
  'props.calculating': 'Подсчёт размера…',
  'props.empty': '—',
  'props.contentsValue': '{folders}, {files}',

  'toast.thisIsFolder': 'Это папка',
  'toast.editArchiveDisabled': 'Редактирование внутри архива недоступно',
  'toast.moveFromArchive': 'Перемещать файлы из архива нельзя — используйте копирование',
  'toast.cannotCreateFolderInArchive': 'Нельзя создавать папки внутри архива',
  'toast.cannotCreateFileInArchive': 'Нельзя создавать файлы внутри архива',
  'toast.cannotDeleteInArchive': 'Нельзя удалять файлы внутри архива',
  'toast.cannotRenameInArchive': 'Нельзя переименовывать файлы внутри архива',
  'toast.cannotCreateArchiveInArchive': 'Нельзя создать архив внутри другого архива',
  'toast.cannotMoveIntoItself': 'Нельзя переместить папку в саму себя',
  'toast.extractNotArchive': 'Выделенные элементы не являются архивами',
  'toast.bookmarkAdded': 'Закладка добавлена',
  'toast.mkdirFailed': 'Не удалось создать папку',
  'toast.fileExists': 'Такой файл уже существует',
  'toast.renameFailed': 'Не удалось переименовать',
  'toast.renamed': 'Переименовано: {n}',
  'toast.copied': 'Скопировано: {n}',
  'toast.copyFailed': 'Не удалось скопировать в буфер обмена',
  'toast.clipboardEmpty': 'Буфер обмена пуст',
  'toast.cannotPasteToVirtual': 'Нельзя вставить в архив',
  'toast.cut': 'Вырезано: {n}',
  'toast.pasted': 'Вставлено: {n}',
  'toast.clipboardPasteFailed': 'Не удалось вставить',
  'toast.opDone': '{op} завершено',
  'toast.opDoneSkipped': '{op} завершено, пропущено: {n}',
  'toast.deleted': 'Удалено',
  'toast.deletedSkipped': 'Удалено, пропущено: {n}',
  'toast.saved': 'Сохранено',
  'toast.savedCopy': 'Сохранено: {path}',
  'toast.binaryEditDisabled': 'Двоичный файл нельзя редактировать',

  'hotkey.view': 'Просмотр',
  'hotkey.edit': 'Правка',
  'hotkey.copy': 'Копировать',
  'hotkey.move': 'Переместить',
  'hotkey.mkdir': 'Новая папка',
  'hotkey.delete': 'Удалить',
  'hotkey.bookmarks': 'Закладки',
  'hotkey.tab': 'Вкладка',
  'hotkey.contextMenu': 'Меню',
  'hotkey.extract': 'Извлечь',
  'hotkey.terminal': 'Терминал',
  'hotkey.note': 'Enter — открыть · Backspace — вверх · Space / Insert — выделить',

  'terminal.title': 'Терминал',
  'terminal.close': 'Закрыть терминал (Ctrl+`)',
  'terminal.restart': 'Перезапустить оболочку в текущей папке',
  'terminal.exited': 'Оболочка завершена',

  'panel.closeTab': 'Закрыть вкладку',
  'panel.newTab': 'Новая вкладка (Ctrl+T)',
  'panel.driveFree': 'свободно {size}',
  'panel.archive': 'Архив',
  'panel.filterPlaceholder': 'Быстрый фильтр…',
  'panel.editPath': 'Изменить путь (Ctrl+Shift+L)',
  'panel.pathPlaceholder': 'Введите путь и нажмите Enter…',
  'panel.counts': '{folders}, {files}',
  'panel.selected': '{count} выбрано, {size}',
  'panel.showHidden': 'Показать скрытые (Ctrl+H)',
  'panel.hideHidden': 'Скрыть скрытые (Ctrl+H)',
  'panel.computing': 'Подсчёт…',
  'panel.sizeInfo': '{size} · {folders}, {files}',

  'file.colName': 'Имя',
  'file.colExt': 'Расш.',
  'file.colSize': 'Размер',
  'file.colDate': 'Дата',
  'file.colAttrs': 'Атрибуты',
  'file.dirPlaceholder': '<ПАПКА>',
  'file.empty': 'Папка пуста',
  'file.attrLegend':
    'D — папка, R — только чтение, H — скрытый, S — системный, A — архив, L — ссылка, C — сжатый, E — шифрованный, O — офлайн, T — временный, I — без индекса',

  'finder.title': 'Поиск файлов',
  'finder.root': 'Где искать',
  'finder.mask': 'Маска (например, *.txt; *.md)',
  'finder.text': 'Текст в файле (содержимое)',
  'finder.textPlaceholder': 'искать в содержимом…',
  'finder.recursive': 'Включая подпапки',
  'finder.caseSensitive': 'Учитывать регистр',
  'finder.search': 'Найти',
  'finder.searching': 'Поиск…',
  'finder.empty': 'Ничего не найдено',
  'finder.count': 'Найдено: {n}',
  'finder.truncated': 'показаны не все результаты',
  'finder.hint': 'Двойной клик — перейти к файлу',
  'finder.keys':
    'Tab — поля · ↑↓ — перемещение · F3 — просмотр · F4 — правка · Enter — найти · Esc — закрыть',
  'finder.results': 'Результаты поиска',
  'finder.resize': 'Потяните, чтобы изменить размер',
  'finder.canceled': 'поиск прерван',
  'finder.regex': 'Регулярное выражение',
  'finder.searchArchives': 'Искать в архивах',
  'finder.minSize': 'Мин. размер',
  'finder.maxSize': 'Макс. размер',
  'finder.minDate': 'С даты',
  'finder.maxDate': 'По дату',
  'finder.selectedRoots': 'Искать в выделенных ({n})',

  'op.copy.title': 'Копирование',
  'op.move.title': 'Перемещение',
  'op.copy.verb': 'Копировать',
  'op.move.verb': 'Переместить',
  'op.archive.title': 'Создание архива',
  'op.archive.verb': 'Создать архив',
  'op.extract.title': 'Распаковка архива',
  'op.extract.verb': 'Извлечь',
  'op.archiveEdit.title': 'Изменение архива',

  'ops.title': 'Операции',
  'ops.pause': 'Пауза',
  'ops.resume': 'Продолжить',
  'ops.queued': 'В очереди',
  'ops.running': 'Выполняется',
  'ops.paused': 'Пауза',
  'ops.done': 'Готово',
  'ops.canceled': 'Отменено',
  'ops.error': 'Ошибка',
  'ops.conflict': 'Конфликт',
  'ops.remove': 'Убрать из списка',
  'ops.clear': 'Очистить завершённые',
  'ops.collapse': 'Свернуть',
  'ops.expand': 'Развернуть',
  'ops.skippedCount': 'Пропущено: {n}',

  'dialog.enterDest': 'Укажите папку назначения',
  'dialog.destFolder': 'Папка назначения',
  'dialog.extractFolder': 'Извлечь в отдельную папку',
  'dialog.canceled': 'Отменено',
  'dialog.unknownError': 'Неизвестная ошибка',
  'dialog.fileExists': 'Файл уже существует:',
  'dialog.running': 'Выполняется…',
  'dialog.filesProgress': '{done} / {total} файлов',
  'dialog.overwriteAll': 'Перезаписать все',
  'dialog.skip': 'Пропустить',
  'dialog.skipAll': 'Пропустить все',
  'dialog.deleteSkipPrompt': 'Не удалось удалить. Пропустить этот элемент?',
  'dialog.copySkipPrompt': 'Не удалось скопировать. Пропустить этот элемент?',
  'dialog.moveSkipPrompt': 'Не удалось переместить. Пропустить этот элемент?',
  'dialog.conflictSource': 'Источник',
  'dialog.conflictDest': 'Назначение',
  'dialog.overwrite': 'Перезаписать',
  'dialog.keepNewer': 'Только новее/больше',
  'dialog.rename': 'Переименовать',
  'dialog.applyAll': 'Применить ко всем',
  'dialog.recycleUnavailable': 'Корзина недоступна: {error}',
  'dialog.deleteFailed': 'Не удалось удалить',
  'dialog.delete.title': 'Удаление',
  'dialog.andMore': '…и ещё {n}',
  'dialog.toRecycle': 'В корзину',
  'dialog.permanentHint': 'Файлы будут удалены безвозвратно.',
  'dialog.deleting': 'Удаление…',
  'dialog.deleteToRecycle': 'Удалить в корзину',
  'dialog.deletePermanently': 'Удалить безвозвратно',
  'dialog.archiveDelete.title': 'Удаление из архива',
  'dialog.archiveDelete.hint': 'Элементы будут удалены из архива {name} безвозвратно.',
  'dialog.archiveDelete.confirm': 'Удалить из архива',
  'dialog.archiveAdd.dest': 'Папка внутри архива',
  'dialog.password.title': 'Пароль архива',
  'dialog.password.label': 'Пароль для {name}',

  'menu.bookmarks': 'Закладки',
  'menu.drives': 'Диски',
  'menu.noBookmarks': 'Закладок пока нет',
  'menu.removeBookmark': 'Удалить закладку (Del)',
  'menu.addCurrentTitle': 'Добавить {path}',
  'menu.addCurrent': 'Добавить текущую папку',
  'menu.bookmarksHint': '↑↓ — выбор, Enter — перейти, Del — удалить',
  'menu.freeOf': '{free} свободно из {total}',
  'menu.networkLocation': 'Сетевое размещение',
  'menu.mtpDevice': 'Телефон (MTP)',
  'menu.addNetwork': 'Добавить сетевое размещение…',
  'menu.addNetworkHint': 'SFTP, FTP, WebDAV, SMB',

  'net.title': 'Сетевые размещения',
  'net.add': 'Добавить…',
  'net.remove': 'Удалить',
  'net.empty': 'Нет сохранённых размещений',
  'net.newLocation': 'Новое размещение',
  'net.selectOrAdd': 'Выберите размещение или добавьте новое',
  'net.kind': 'Протокол',
  'net.name': 'Название',
  'net.host': 'Сервер',
  'net.port': 'Порт',
  'net.user': 'Пользователь',
  'net.secret': 'Пароль',
  'net.keyPath': 'Файл закрытого ключа (необязательно)',
  'net.path': 'Начальный каталог',
  'net.secureFtp': 'FTPS (TLS)',
  'net.secureDav': 'HTTPS',
  'net.test': 'Проверить',
  'net.testOk': 'Подключение успешно',
  'net.duplicate': 'Размещение с таким протоколом и сервером уже есть',
  'net.testFailed': 'Не удалось подключиться',

  'viewer.badgeBinary': 'бинарный',
  'viewer.badgeTruncated': 'загружено не всё',
  'viewer.badgeArchiveReadonly': 'архив: только чтение',
  'viewer.edit': 'Редактировать (F4)',
  'viewer.wrap': 'Перенос строк (Alt+W)',
  'viewer.search': 'Поиск (Ctrl+F)',
  'viewer.save': 'Сохранить (F2)',
  'viewer.saveAs': 'Сохранить как…',
  'viewer.saveCopy': 'Сохранить копию…',
  'viewer.close': 'Закрыть (Esc)',
  'viewer.actions': 'Действия редактора',
  'viewer.unsaved': 'Есть несохранённые изменения.',
  'viewer.saveAndClose': 'Сохранить и закрыть',
  'viewer.closeWithoutSave': 'Закрыть без сохранения',
  'viewer.loading': 'Загрузка…',
  'viewer.lineCol': 'Лн {line}, Кол {col}',
  'viewer.modified': '● изменено',
  'viewer.hint':
    'Ctrl+D — мультикурсор · Ctrl+F — поиск · F4 — режим правки · Tab — кнопки · ←→ — выбор кнопки',
  'viewer.badgeImage': 'изображение',
  'viewer.imageTooLarge': 'Изображение слишком большое для встроенного просмотра',
  'viewer.openExternal': 'Открыть в системе',
  'viewer.zoomIn': 'Увеличить (+)',
  'viewer.zoomOut': 'Уменьшить (−)',
  'viewer.rotate': 'Повернуть (R)',
  'viewer.fit': 'Вписать (F)',
  'viewer.actual': '1:1',
  'viewer.reset': 'Сбросить (0)',
  'viewer.preview': 'Предпросмотр (M)',
  'viewer.source': 'Исходный текст (M)',
  'viewer.imageHint': 'Колесо — масштаб · +/− — зум · 0 — сброс · R — поворот · F — вписать',
  'viewer.pdfHint': 'Прокрутите для просмотра страниц · Открыть в системе — внешний редактор',
  'viewer.pdfTooLarge': 'PDF слишком большой для встроенного просмотра',
  'viewer.previewHint': 'Предпросмотр Markdown · M — исходник',
  'toast.openFailed': 'Не удалось открыть',
  'toast.imageTooLarge': 'Изображение слишком большое для просмотра здесь',
  'toast.selectedForCompare': 'Выбран для сравнения',
  'toast.noCompareFile': 'Сначала выберите файл для сравнения',
  'toast.sameFile': 'Нельзя сравнить файл с самим собой',
  'toast.diffBinary': 'Сравнение доступно только для текстовых файлов',
  'toast.syncNothing': 'Нет новых или более новых файлов для синхронизации',
  'toast.syncDone': 'Синхронизировано объектов: {n}',
  'toast.syncDoneSkipped': 'Синхронизировано, пропущено: {n}',
  'toast.syncFailed': 'Ошибка синхронизации',
  'toast.cannotSyncToVirtual': 'Синхронизация внутрь архива недоступна',
} as const;

type MessageKey = keyof typeof ruStrings;

const enStrings: Record<MessageKey, string> = {
  'app.language': 'Language',
  'app.commands': 'Commands',

  'palette.placeholder': 'Type a command or search…',
  'palette.empty': 'No matching commands',
  'palette.hint': '↑↓ — select · Enter — run · Esc — close',
  'palette.current': 'current',
  'palette.group.navigation': 'Navigation',
  'palette.group.tabs': 'Tabs',
  'palette.group.files': 'Files',
  'palette.group.view': 'View',
  'palette.group.bookmarks': 'Bookmarks',
  'palette.group.lang': 'Language',
  'palette.group.theme': 'Theme',

  'cmd.goUp': 'Go to parent folder',
  'cmd.editPath': 'Go to path…',
  'cmd.switchPanel': 'Switch active panel',
  'cmd.focusLeft': 'Focus left panel',
  'cmd.focusRight': 'Focus right panel',
  'cmd.refresh': 'Refresh active panel',
  'cmd.refreshBoth': 'Refresh both panels',
  'cmd.find': 'Find files',
  'cmd.drivesLeft': 'Open drives (left panel)',
  'cmd.drivesRight': 'Open drives (right panel)',
  'cmd.newTab': 'New tab',
  'cmd.closeTab': 'Close tab',
  'cmd.nextTab': 'Next tab',
  'cmd.prevTab': 'Previous tab',
  'cmd.view': 'View file',
  'cmd.edit': 'Edit file',
  'cmd.copy': 'Copy to other panel',
  'cmd.move': 'Move to other panel',
  'cmd.archive': 'Pack into archive…',
  'cmd.extractAll': 'Extract archive to folder…',
  'cmd.extractHere': 'Extract archive here…',
  'cmd.newFolder': 'New folder',
  'cmd.newFile': 'New file',
  'cmd.rename': 'Rename',
  'cmd.bulkRename': 'Bulk rename…',
  'cmd.delete': 'Delete',
  'cmd.selectAll': 'Select all',
  'cmd.clearSelection': 'Clear selection',
  'cmd.sortName': 'Sort by name',
  'cmd.sortExt': 'Sort by extension',
  'cmd.sortSize': 'Sort by size',
  'cmd.sortDate': 'Sort by date',
  'cmd.showBookmarks': 'Show bookmarks',
  'cmd.addBookmark': 'Add current folder to bookmarks',
  'cmd.networkLocations': 'Network locations…',
  'cmd.contextMenu': 'Windows context menu',
  'cmd.langRu': 'Language: Russian',
  'cmd.langEn': 'Language: English',
  'cmd.toggleTerminal': 'Show or hide the terminal',
  'cmd.terminalHere': 'Terminal in the current folder',
  'cmd.properties': 'Properties / size…',
  'cmd.copyPath': 'Copy path',
  'cmd.copyName': 'Copy name',
  'cmd.calcSize': 'Calculate size',
  'cmd.toggleHidden': 'Toggle hidden files',
  'cmd.selectForCompare': 'Select for compare',
  'cmd.compareForSelected': 'Compare for selected',
  'cmd.syncDirs': 'Sync directories (newer only)',
  'cmd.compareDirs': 'Compare directories',
  'cmd.toggleHighlightNew': 'Highlight new items',
  'cmd.setNewItemHours': 'New item highlight hours…',

  'theme.slate': 'Theme: Slate (default)',
  'theme.totalcmd': 'Theme: Total Commander',
  'theme.midnight': 'Theme: Midnight (OLED)',

  'common.cancel': 'Cancel',
  'common.close': 'Close',
  'common.create': 'Create',
  'common.ok': 'OK',
  'common.rename': 'Rename',
  'common.save': 'Save',

  'dialog.newItemHours.title': 'Highlight duration',
  'dialog.newItemHours.label': 'Hours (default 24)',

  'dialog.newFolder.title': 'New folder',
  'dialog.newFolder.label': 'Folder name',
  'dialog.newFile.title': 'New file',
  'dialog.newFile.label': 'File name',
  'dialog.rename.title': 'Rename',
  'dialog.rename.label': 'New name',
  'dialog.bulkRename.title': 'Bulk rename',
  'dialog.bulkRename.find': 'Find',
  'dialog.bulkRename.replace': 'Replace',
  'dialog.bulkRename.mask': 'Name mask',
  'dialog.bulkRename.maskHint': 'Tokens: {name} — name without extension, {ext} — extension, {n} — counter. Leave empty to only replace.',
  'dialog.bulkRename.caseSensitive': 'Match case',
  'dialog.bulkRename.start': 'Counter from',
  'dialog.bulkRename.digits': 'Digits',
  'dialog.bulkRename.noChanges': 'No changes',
  'dialog.bulkRename.invalid': 'Some names are empty or duplicated — adjust the mask.',
  'dialog.bulkRename.apply': 'Rename ({n})',
  'dialog.defaultNewFolder': 'New folder',
  'dialog.defaultNewFile': 'New file.txt',
  'dialog.archivePath': 'Archive path',
  'dialog.enterArchiveName': 'Enter an archive name',
  'dialog.saveAs.title': 'Save as',
  'dialog.saveAs.copyTitle': 'Save copy',
  'dialog.saveAs.label': 'Destination path',
  'dialog.saveAs.empty': 'Enter a destination path',
  'dialog.saveAs.virtualDest': 'Cannot save inside an archive',
  'dialog.saveAs.overwrite': 'File already exists. Overwrite?',
  'dialog.properties.title': 'Properties',
  'props.type': 'Type',
  'props.typeFile': 'File',
  'props.typeFolder': 'Folder',
  'props.typeArchive': 'Archive',
  'props.path': 'Path',
  'props.size': 'Size',
  'props.contents': 'Contents',
  'props.modified': 'Modified',
  'props.attributes': 'Attributes',
  'props.permissions': 'Permissions',
  'props.inArchive': 'Inside archive',
  'props.calculating': 'Calculating size…',
  'props.empty': '—',
  'props.contentsValue': '{folders}, {files}',

  'toast.thisIsFolder': 'This is a folder',
  'toast.editArchiveDisabled': 'Editing inside an archive is not supported',
  'toast.moveFromArchive': 'Cannot move files out of an archive — use copy instead',
  'toast.cannotCreateFolderInArchive': 'Cannot create folders inside an archive',
  'toast.cannotCreateFileInArchive': 'Cannot create files inside an archive',
  'toast.cannotDeleteInArchive': 'Cannot delete files inside an archive',
  'toast.cannotRenameInArchive': 'Cannot rename files inside an archive',
  'toast.cannotCreateArchiveInArchive': 'Cannot create an archive inside another archive',
  'toast.cannotMoveIntoItself': 'Cannot move a folder into itself',
  'toast.extractNotArchive': 'The selected items are not archives',
  'toast.bookmarkAdded': 'Bookmark added',
  'toast.mkdirFailed': 'Could not create folder',
  'toast.fileExists': 'File already exists',
  'toast.renameFailed': 'Could not rename',
  'toast.renamed': 'Renamed: {n}',
  'toast.copied': 'Copied: {n}',
  'toast.copyFailed': 'Could not copy to the clipboard',
  'toast.clipboardEmpty': 'Clipboard is empty',
  'toast.cannotPasteToVirtual': 'Cannot paste into an archive',
  'toast.cut': 'Cut: {n}',
  'toast.pasted': 'Pasted: {n}',
  'toast.clipboardPasteFailed': 'Paste failed',
  'toast.opDone': '{op} completed',
  'toast.opDoneSkipped': '{op} completed, skipped: {n}',
  'toast.deleted': 'Deleted',
  'toast.deletedSkipped': 'Deleted, skipped: {n}',
  'toast.saved': 'Saved',
  'toast.savedCopy': 'Saved: {path}',
  'toast.binaryEditDisabled': 'Cannot edit a binary file',

  'hotkey.view': 'View',
  'hotkey.edit': 'Edit',
  'hotkey.copy': 'Copy',
  'hotkey.move': 'Move',
  'hotkey.mkdir': 'New folder',
  'hotkey.delete': 'Delete',
  'hotkey.bookmarks': 'Bookmarks',
  'hotkey.tab': 'Tab',
  'hotkey.contextMenu': 'Menu',
  'hotkey.extract': 'Extract',
  'hotkey.terminal': 'Terminal',
  'hotkey.note': 'Enter — open · Backspace — up · Space / Insert — select',

  'terminal.title': 'Terminal',
  'terminal.close': 'Close terminal (Ctrl+`)',
  'terminal.restart': 'Restart the shell in the current folder',
  'terminal.exited': 'Shell exited',

  'panel.closeTab': 'Close tab',
  'panel.newTab': 'New tab (Ctrl+T)',
  'panel.driveFree': '{size} free',
  'panel.archive': 'Archive',
  'panel.filterPlaceholder': 'Quick filter…',
  'panel.editPath': 'Edit path (Ctrl+Shift+L)',
  'panel.pathPlaceholder': 'Enter a path and press Enter…',
  'panel.counts': '{folders}, {files}',
  'panel.selected': '{count} selected, {size}',
  'panel.showHidden': 'Show hidden files (Ctrl+H)',
  'panel.hideHidden': 'Hide hidden files (Ctrl+H)',
  'panel.computing': 'Calculating…',
  'panel.sizeInfo': '{size} · {folders}, {files}',

  'file.colName': 'Name',
  'file.colExt': 'Ext',
  'file.colSize': 'Size',
  'file.colDate': 'Date',
  'file.colAttrs': 'Attributes',
  'file.dirPlaceholder': '<DIR>',
  'file.empty': 'Folder is empty',
  'file.attrLegend':
    'D — directory, R — read-only, H — hidden, S — system, A — archive, L — reparse point, C — compressed, E — encrypted, O — offline, T — temporary, I — not indexed',

  'finder.title': 'Find files',
  'finder.root': 'Search in',
  'finder.mask': 'Mask (e.g. *.txt; *.md)',
  'finder.text': 'Text in file (contents)',
  'finder.textPlaceholder': 'search file contents…',
  'finder.recursive': 'Include subfolders',
  'finder.caseSensitive': 'Case sensitive',
  'finder.search': 'Find',
  'finder.searching': 'Searching…',
  'finder.empty': 'Nothing found',
  'finder.count': 'Found: {n}',
  'finder.truncated': 'showing first results',
  'finder.hint': 'Double-click to reveal',
  'finder.keys':
    'Tab — cycle · ↑↓ — move · F3 — view · F4 — edit · Enter — find · Esc — close',
  'finder.results': 'Search results',
  'finder.resize': 'Drag to resize',
  'finder.canceled': 'search canceled',
  'finder.regex': 'Regular expression',
  'finder.searchArchives': 'Search inside archives',
  'finder.minSize': 'Min size',
  'finder.maxSize': 'Max size',
  'finder.minDate': 'From date',
  'finder.maxDate': 'To date',
  'finder.selectedRoots': 'Selected directories ({n})',

  'op.copy.title': 'Copying',
  'op.move.title': 'Moving',
  'op.copy.verb': 'Copy',
  'op.move.verb': 'Move',
  'op.archive.title': 'Creating archive',
  'op.archive.verb': 'Create archive',
  'op.extract.title': 'Extracting archive',
  'op.extract.verb': 'Extract',
  'op.archiveEdit.title': 'Editing archive',

  'ops.title': 'Operations',
  'ops.pause': 'Pause',
  'ops.resume': 'Resume',
  'ops.queued': 'Queued',
  'ops.running': 'Running',
  'ops.paused': 'Paused',
  'ops.done': 'Done',
  'ops.canceled': 'Canceled',
  'ops.error': 'Failed',
  'ops.conflict': 'Conflict',
  'ops.remove': 'Dismiss',
  'ops.clear': 'Clear finished',
  'ops.collapse': 'Collapse',
  'ops.expand': 'Expand',
  'ops.skippedCount': 'Skipped: {n}',

  'dialog.enterDest': 'Enter a destination folder',
  'dialog.destFolder': 'Destination folder',
  'dialog.extractFolder': 'Extract into a separate folder',
  'dialog.canceled': 'Canceled',
  'dialog.unknownError': 'Unknown error',
  'dialog.fileExists': 'File already exists:',
  'dialog.running': 'In progress…',
  'dialog.filesProgress': '{done} / {total} files',
  'dialog.overwriteAll': 'Overwrite all',
  'dialog.skip': 'Skip',
  'dialog.skipAll': 'Skip all',
  'dialog.deleteSkipPrompt': 'Could not delete. Skip this item?',
  'dialog.copySkipPrompt': 'Could not copy. Skip this item?',
  'dialog.moveSkipPrompt': 'Could not move. Skip this item?',
  'dialog.conflictSource': 'Source',
  'dialog.conflictDest': 'Target',
  'dialog.overwrite': 'Overwrite',
  'dialog.keepNewer': 'Only newer/larger',
  'dialog.rename': 'Rename',
  'dialog.applyAll': 'Apply to all',
  'dialog.recycleUnavailable': 'Recycle bin unavailable: {error}',
  'dialog.deleteFailed': 'Could not delete',
  'dialog.delete.title': 'Delete',
  'dialog.andMore': '…and {n} more',
  'dialog.toRecycle': 'Move to recycle bin',
  'dialog.permanentHint': 'Files will be deleted permanently.',
  'dialog.deleting': 'Deleting…',
  'dialog.deleteToRecycle': 'Delete to recycle bin',
  'dialog.deletePermanently': 'Delete permanently',
  'dialog.archiveDelete.title': 'Delete from archive',
  'dialog.archiveDelete.hint': 'The items will be removed from {name} permanently.',
  'dialog.archiveDelete.confirm': 'Delete from archive',
  'dialog.archiveAdd.dest': 'Folder inside the archive',
  'dialog.password.title': 'Archive password',
  'dialog.password.label': 'Password for {name}',

  'menu.bookmarks': 'Bookmarks',
  'menu.drives': 'Drives',
  'menu.noBookmarks': 'No bookmarks yet',
  'menu.removeBookmark': 'Remove bookmark (Del)',
  'menu.addCurrentTitle': 'Add {path}',
  'menu.addCurrent': 'Add current folder',
  'menu.bookmarksHint': '↑↓ — select, Enter — go, Del — remove',
  'menu.freeOf': '{free} free of {total}',
  'menu.networkLocation': 'Network location',
  'menu.mtpDevice': 'Phone (MTP)',
  'menu.addNetwork': 'Add network location…',
  'menu.addNetworkHint': 'SFTP, FTP, WebDAV, SMB',

  'net.title': 'Network locations',
  'net.add': 'Add…',
  'net.remove': 'Remove',
  'net.empty': 'No saved locations',
  'net.newLocation': 'New location',
  'net.selectOrAdd': 'Select a location or add a new one',
  'net.kind': 'Protocol',
  'net.name': 'Name',
  'net.host': 'Host',
  'net.port': 'Port',
  'net.user': 'User',
  'net.secret': 'Password',
  'net.keyPath': 'Private key file (optional)',
  'net.path': 'Initial directory',
  'net.secureFtp': 'FTPS (TLS)',
  'net.secureDav': 'HTTPS',
  'net.test': 'Test',
  'net.testOk': 'Connection succeeded',
  'net.duplicate': 'A location with this protocol and host already exists',
  'net.testFailed': 'Connection failed',

  'viewer.badgeBinary': 'binary',
  'viewer.badgeTruncated': 'partially loaded',
  'viewer.badgeArchiveReadonly': 'archive: read-only',
  'viewer.edit': 'Edit (F4)',
  'viewer.wrap': 'Word wrap (Alt+W)',
  'viewer.search': 'Search (Ctrl+F)',
  'viewer.save': 'Save (F2)',
  'viewer.saveAs': 'Save as…',
  'viewer.saveCopy': 'Save copy…',
  'viewer.close': 'Close (Esc)',
  'viewer.actions': 'Editor actions',
  'viewer.unsaved': 'You have unsaved changes.',
  'viewer.saveAndClose': 'Save and close',
  'viewer.closeWithoutSave': 'Close without saving',
  'viewer.loading': 'Loading…',
  'viewer.lineCol': 'Ln {line}, Col {col}',
  'viewer.modified': '● modified',
  'viewer.hint':
    'Ctrl+D — multi-cursor · Ctrl+F — search · F4 — edit mode · Tab — buttons · ←→ — pick button',
  'viewer.badgeImage': 'image',
  'viewer.imageTooLarge': 'Image is too large for the built-in viewer',
  'viewer.openExternal': 'Open with system app',
  'viewer.zoomIn': 'Zoom in (+)',
  'viewer.zoomOut': 'Zoom out (−)',
  'viewer.rotate': 'Rotate (R)',
  'viewer.fit': 'Fit (F)',
  'viewer.actual': '1:1',
  'viewer.reset': 'Reset (0)',
  'viewer.preview': 'Preview (M)',
  'viewer.source': 'Source (M)',
  'viewer.imageHint': 'Wheel — zoom · +/− — zoom · 0 — reset · R — rotate · F — fit',
  'viewer.pdfHint': 'Scroll to browse pages · Open with system app to edit',
  'viewer.pdfTooLarge': 'PDF is too large for the built-in viewer',
  'viewer.previewHint': 'Markdown preview · M — source',
  'toast.openFailed': 'Could not open',
  'toast.imageTooLarge': 'Image is too large to preview here',
  'toast.selectedForCompare': 'Selected for compare',
  'toast.noCompareFile': 'Select a file for compare first',
  'toast.sameFile': 'Cannot compare a file with itself',
  'toast.diffBinary': 'Comparison is only available for text files',
  'toast.syncNothing': 'No new or newer files to sync',
  'toast.syncDone': 'Synced {n} items',
  'toast.syncDoneSkipped': 'Synced, skipped {n}',
  'toast.syncFailed': 'Sync failed',
  'toast.cannotSyncToVirtual': 'Cannot sync into an archive',
};

// ------------------------------------------------------------------- plurals

interface PluralForms {
  zero?: string;
  one?: string;
  two?: string;
  few?: string;
  many?: string;
  other: string;
}

const ruPlurals = {
  'panel.folders': { one: '{n} папка', few: '{n} папки', many: '{n} папок', other: '{n} папки' },
  'panel.files': { one: '{n} файл', few: '{n} файла', many: '{n} файлов', other: '{n} файла' },
  'dialog.objects': { one: '{n} объект', few: '{n} объекта', many: '{n} объектов', other: '{n} объекта' },
  'viewer.cursors': { one: '{n} курсор', few: '{n} курсора', many: '{n} курсоров', other: '{n} курсора' },
} satisfies Record<string, PluralForms>;

type PluralKey = keyof typeof ruPlurals;

const enPlurals: Record<PluralKey, PluralForms> = {
  'panel.folders': { one: '{n} folder', other: '{n} folders' },
  'panel.files': { one: '{n} file', other: '{n} files' },
  'dialog.objects': { one: '{n} item', other: '{n} items' },
  'viewer.cursors': { one: '{n} cursor', other: '{n} cursors' },
};

const STRINGS: Record<Language, Record<MessageKey, string>> = {
  ru: ruStrings,
  en: enStrings,
};

const PLURALS: Record<Language, Record<PluralKey, PluralForms>> = {
  ru: ruPlurals,
  en: enPlurals,
};

// -------------------------------------------------------------- pure helpers

export type TranslationParams = Record<string, string | number>;

function interpolate(template: string, params?: TranslationParams): string {
  if (!params) {
    return template;
  }
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in params ? String(params[key]) : match,
  );
}

const pluralRules: Partial<Record<Language, Intl.PluralRules>> = {};

function rulesFor(lang: Language): Intl.PluralRules {
  let rules = pluralRules[lang];
  if (!rules) {
    rules = new Intl.PluralRules(lang);
    pluralRules[lang] = rules;
  }
  return rules;
}

const numberFormats: Partial<Record<Language, Intl.NumberFormat>> = {};

function numberFormat(lang: Language): Intl.NumberFormat {
  let fmt = numberFormats[lang];
  if (!fmt) {
    fmt = new Intl.NumberFormat(LOCALE_BY_LANG[lang]);
    numberFormats[lang] = fmt;
  }
  return fmt;
}

export function getLocale(lang: Language): string {
  return LOCALE_BY_LANG[lang];
}

function translate(lang: Language, key: MessageKey, params?: TranslationParams): string {
  return interpolate(STRINGS[lang][key], params);
}

function translatePlural(
  lang: Language,
  key: PluralKey,
  count: number,
  params?: TranslationParams,
): string {
  const forms = PLURALS[lang][key];
  const category = rulesFor(lang).select(count);
  const template = forms[category] ?? forms.other;
  return interpolate(template, { n: numberFormat(lang).format(count), ...params });
}

// The active language is also mirrored in module state so non-React helpers
// (date/count formatting, sorting) can follow it without prop drilling.
const STORAGE_KEY = 'go-commander.lang';

export function detectLanguage(): Language {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'ru' || saved === 'en') {
      return saved;
    }
    const nav = window.navigator.language?.toLowerCase() ?? '';
    if (nav.startsWith('ru')) {
      return 'ru';
    }
  } catch {
    // localStorage may be unavailable in restricted contexts
  }
  return 'en';
}

let currentLanguage: Language = detectLanguage();

export function getLanguage(): Language {
  return currentLanguage;
}

// ------------------------------------------------------------------ React API

export interface I18nValue {
  lang: Language;
  setLang: (lang: Language) => void;
  t: (key: MessageKey, params?: TranslationParams) => string;
  tn: (key: PluralKey, count: number, params?: TranslationParams) => string;
  formatCount: (n: number) => string;
}

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<Language>(() => currentLanguage);

  currentLanguage = lang;

  useEffect(() => {
    currentLanguage = lang;
    document.documentElement.lang = lang;
    try {
      window.localStorage.setItem(STORAGE_KEY, lang);
    } catch {
      // ignore persistence failures
    }
  }, [lang]);

  const setLang = useCallback((next: Language) => {
    currentLanguage = next;
    setLangState(next);
  }, []);

  const value = useMemo<I18nValue>(
    () => ({
      lang,
      setLang,
      t: (key, params) => translate(lang, key, params),
      tn: (key, count, params) => translatePlural(lang, key, count, params),
      formatCount: (n) => numberFormat(lang).format(n),
    }),
    [lang, setLang],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within an I18nProvider');
  }
  return ctx;
}
