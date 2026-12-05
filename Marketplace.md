
<div align="center">

# Setify C++

### Your C++ Environment, Ready in Minutes.

**A simpler way to set up C++ development in Visual Studio Code.**

Detect your compiler, prepare your toolchain, and configure VS Code — all through one guided setup experience.

[![Version](https://img.shields.io/badge/Version-1.1.8-blue?logo=visualstudiocode)](https://marketplace.visualstudio.com/items?itemName=Syntrojex.setify-cpp)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-blue)](#-platform-support)
[![License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

</div>

---

## 🚀 Why Setify C++?

Getting C++ ready in VS Code can be confusing, especially for beginners. You may need to find a compiler, install a toolchain, configure compiler paths, and set up IntelliSense before writing your first program.

**Setify C++ simplifies this process.**

It checks your system for an existing C++ compiler and configures Visual Studio Code to use it. If the required compiler is missing, it guides or starts the appropriate platform-specific setup process.

Less configuration. Fewer manual steps. More time for coding.

---

## ✨ Features

### ⚙️ Automatic Compiler Detection
- Detects available C++ compilers on your system.
- Checks system PATH and common installation locations.
- Reuses an existing compiler whenever possible.

### 📦 Automated Toolchain Setup
- Automatically downloads and installs MinGW-w64 on Windows when required.
- Detects `clang++` or `g++` on macOS.
- Launches Apple's Xcode Command Line Tools installation when needed.
- Provides Linux compiler detection and setup guidance.

### 🔧 VS Code Configuration
- Configures the detected compiler path.
- Sets up relevant C/C++ extension settings.
- Configures IntelliSense integration.
- Applies the appropriate C++ language standard settings.

### 🌐 Reliable Download Handling
- Supports retrying interrupted downloads.
- Resumes partial downloads when supported by the server.
- Supports configured proxy settings.
- Includes additional Windows networking fallback behavior.

### 🛠️ Setup Recovery
- Handles incomplete installation scenarios.
- Uses installation locking to avoid overlapping setup operations.
- Allows users to run the setup process again when needed.

### 📊 Setup Progress & Diagnostics
- Displays setup progress and diagnostic messages.
- Provides a dedicated **Setify C++** Output channel.
- Helps users identify setup-related problems.

---

## 💻 Platform Support

Setify C++ supports compiler detection and platform-specific setup workflows.

| Operating System | Supported Setup |
|---|---|
| Windows 10 / 11 | Compiler detection and automated MinGW-w64 installation |
| macOS | `clang++` / `g++` detection and Xcode Command Line Tools installation |
| Linux | Installed `g++` detection and VS Code configuration |

**Important:**
- macOS may require your approval to install Xcode Command Line Tools.
- Linux users must install `g++` through their distribution's package manager if it is not already installed.

---

## 🚀 Get Started

Getting started is simple:

1. Open **Visual Studio Code**.
2. Visit the [Setify C++ Marketplace page](https://marketplace.visualstudio.com/items?itemName=Syntrojex.setify-cpp).
3. Click **Install**.
4. Allow the setup process to complete.
5. Open a folder and create your first C++ file.

You're ready to start coding!

## 🧪 Try Your First C++ Program

Create a file named `main.cpp` and add:

```cpp
#include <iostream>

int main() {
    std::cout << "Hello, C++!" << '\n';
    return 0;
}
```

Save your file and use the **Run** button provided by Microsoft's C/C++ extension.

Your program output should appear in the VS Code integrated terminal.

---

## 🔄 Run Setup Again

Need to retry the setup or configure a newly installed compiler?

You can run Setify C++ setup again anytime:

1. Open the Command Palette:
   - Windows / Linux: `Ctrl + Shift + P`
   - macOS: `Cmd + Shift + P`
2. Search for:

   **Setify C++: Setup C++ Compiler**

3. Select the command and allow the process to complete.

---

## 🔍 Troubleshooting

| Problem | Possible Solution |
|---|---|
| Compiler not detected | Check whether `g++` or `clang++` is installed and available in PATH. |
| Windows download fails | Check your internet connection, proxy configuration, or network restrictions. |
| IntelliSense is not working | Make sure Microsoft's C/C++ extension is enabled and run Setify setup again. |
| Setup seems incomplete | Run the setup command again. |
| Need setup logs | Open **View → Output** and select **Setify C++**. |

Still having trouble?

**[Report an Issue](https://github.com/Syntrojex/setify-cpp-vscode/issues)**

When reporting a problem, include your operating system, VS Code version, steps to reproduce, and relevant setup logs. Remove any private information before sharing.

---

## ℹ️ Requirements & Notes

- Visual Studio Code.
- Microsoft's **C/C++** extension (installed as a dependency).
- An internet connection when downloading the Windows toolchain.
- Platform-specific compiler requirements.

**Setify C++ prepares your development environment.** It does not replace the actual C++ compiler or Microsoft's C/C++ extension, and it does not automatically fix errors in your source code.

---

<div align="center">

### Start Coding C++ Without the Setup Hassle.

**Install Setify C++ and get your development environment ready.**

[**Get Setify C++ on Visual Studio Marketplace**](https://marketplace.visualstudio.com/items?itemName=Syntrojex.setify-cpp)

<br>

Made with ❤️ by **Muhammad Mustafa Amir**

[GitHub](https://github.com/Syntrojex)

</div>
