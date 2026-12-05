'use strict';
const vscode = require('vscode');
const { findOnPath } = require('./src/find-compiler');
const { isGloballyWired, repairTerminalPathOrder } = require('./src/vscode-global');
const { runInstall } = require('./src/install-flow');
const { isXcodeToolsInstalled } = require('./src/mac-install');

let outputChannel;
let isSettingUp = false;
let xcodeWatcherInterval = null;

function log(msg) {
  outputChannel.appendLine(msg);
}

async function setupWithProgress(silent = false) {
  if (isSettingUp) return null;
  isSettingUp = true;
  if (!silent) outputChannel.show(true);

  let result = null;
  try {
    if (silent) {
      result = await runInstall(log);
    } else {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Setify C++: setting up your C++ compiler',
          cancellable: false
        },
        async (progress) => {
          result = await runInstall(
            (msg) => {
              log(msg);
              progress.report({ message: msg });
            },
            // live download percentage: updates the notification only, the Output channel gets a line every 10 %
            (msg) => progress.report({ message: msg })
          );

          if (result.ok) {
            vscode.window.showInformationMessage(
              'Setify C++: your C++ compiler is ready. Open a .cpp file and use VS Code\'s Run button.'
            );
          } else if (!result.waitingForXcodeInstall) {
            vscode.window.showWarningMessage(`Setify C++: ${result.message}`);
          }
        }
      );
    }
  } finally {
    isSettingUp = false;
  }

  if (result && result.waitingForXcodeInstall) {
    startXcodeWatcher();
  } else {
    stopXcodeWatcher();
    if (silent && result && result.ok) {
      vscode.window.showInformationMessage(
        'Setify C++: Xcode Command Line Tools finished installing — your C++ compiler is ready.'
      );
    }
  }

  return result;
}

function startXcodeWatcher() {
  if (xcodeWatcherInterval) return;
  let checksLeft = 45;
  xcodeWatcherInterval = setInterval(async () => {
    checksLeft--;
    if (checksLeft <= 0) {
      stopXcodeWatcher();
      vscode.window.showWarningMessage(
        'Setify C++: still waiting on Xcode Command Line Tools after 15 minutes. ' +
          'Run "Setify C++: Setup C++ Compiler" once the installer finishes.'
      );
      return;
    }
    if (isXcodeToolsInstalled() && findOnPath()) {
      try {
        await setupWithProgress(true);
      } catch (e) {
        log(`Setup failed unexpectedly: ${e.message}`);
      }
    }
  }, 20000);
}

function stopXcodeWatcher() {
  if (xcodeWatcherInterval) {
    clearInterval(xcodeWatcherInterval);
    xcodeWatcherInterval = null;
  }
}

function activate(context) {
  outputChannel = vscode.window.createOutputChannel('Setify C++');
  context.subscriptions.push(outputChannel);
  context.subscriptions.push({ dispose: stopXcodeWatcher });

  context.subscriptions.push(vscode.commands.registerCommand('setify-cpp.setup', () => setupWithProgress(false)));

  repairTerminalPathOrder(log);

  if (!findOnPath() || !isGloballyWired()) {
    setupWithProgress(false).catch((e) => {
      log(`Setup failed unexpectedly: ${e.message}`);
      vscode.window.showWarningMessage(`Setify C++: setup failed unexpectedly — ${e.message}`);
    });
  }
}

function deactivate() {
  stopXcodeWatcher();
}

module.exports = { activate, deactivate };
