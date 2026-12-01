#!/bin/bash
set -ex

echo "=== Building Multi-Language WASM Toolchain ==="

mkdir -p build
cd build

# ── 1. Go WASM ──
echo "--- Go WASM ---"
cat > hello.go << 'EOF'
package main
import "fmt"
func main() {
    fmt.Println("Hello from Go WASM!")
    fmt.Println("SamWebOS WASI Runtime test successful.")
}
EOF
GOOS=wasip1 GOARCH=wasm go build -o hello.wasm hello.go
echo "✅ hello.wasm ($(ls -lh hello.wasm | awk '{print $5}'))"

cat > echo.go << 'EOF'
package main
import (
    "bufio"
    "fmt"
    "os"
)
func main() {
    scanner := bufio.NewScanner(os.Stdin)
    for scanner.Scan() {
        fmt.Println(scanner.Text())
    }
}
EOF
GOOS=wasip1 GOARCH=wasm go build -o echo.wasm echo.go
echo "✅ echo.wasm ($(ls -lh echo.wasm | awk '{print $5}'))"

cat > fileio.go << 'EOF'
package main
import (
    "fmt"
    "os"
)
func main() {
    os.WriteFile("/tmp/test.txt", []byte("Hello from Go WASM!"), 0644)
    data, _ := os.ReadFile("/tmp/test.txt")
    fmt.Println("File content: " + string(data))
}
EOF
GOOS=wasip1 GOARCH=wasm go build -o fileio.wasm fileio.go
echo "✅ fileio.wasm ($(ls -lh fileio.wasm | awk '{print $5}'))"

# Go → Windows .exe
cat > winhello.go << 'EOF'
package main
import "fmt"
func main() {
    fmt.Println("Hello from Go! Real Windows executable.")
}
EOF
GOOS=windows GOARCH=amd64 go build -o winhello_go.exe winhello.go
echo "✅ winhello_go.exe ($(ls -lh winhello_go.exe | awk '{print $5}'))"

# Go → Linux native
cat > linuxhello.go << 'EOF'
package main
import "fmt"
func main() {
    fmt.Println("Hello from Go! Real Linux x86_64 binary.")
}
EOF
GOOS=linux GOARCH=amd64 go build -o linuxhello_go linuxhello.go
echo "✅ linuxhello_go ($(ls -lh linuxhello_go | awk '{print $5}'))"

# ── 2. C/C++ WASM (via wasi-sdk) ──
echo ""
echo "--- C/C++ WASM ---"

WASI_VERSION=24
WASI_SDK="wasi-sdk-${WASI_VERSION}.0-x86_64-linux"

if [ ! -d "/tmp/${WASI_SDK}" ]; then
    echo "Downloading wasi-sdk-${WASI_VERSION}..."
    wget -q "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-${WASI_VERSION}/${WASI_SDK}.tar.gz" -O /tmp/wasi-sdk.tar.gz
    tar -xzf /tmp/wasi-sdk.tar.gz -C /tmp/
fi

CLANG="/tmp/${WASI_SDK}/bin/clang"
WASI_SYSROOT="/tmp/${WASI_SDK}/share/wasi-sysroot"

# C hello world
cat > hello.c << 'EOF'
#include <stdio.h>
int main() {
    printf("Hello from C WASM!\n");
    printf("SamWebOS WASI Runtime C test.\n");
    return 0;
}
EOF
"$CLANG" --target=wasm32-wasi --sysroot="$WASI_SYSROOT" -o hello_c.wasm hello.c
echo "✅ hello_c.wasm ($(ls -lh hello_c.wasm | awk '{print $5}'))"

# C file I/O
cat > fileio_c.c << 'EOF'
#include <stdio.h>
int main() {
    FILE *f = fopen("/tmp/test_c.txt", "w");
    if (!f) { printf("Error opening file\n"); return 1; }
    fprintf(f, "Hello from C WASM file I/O!");
    fclose(f);
    printf("File written: /tmp/test_c.txt\n");
    f = fopen("/tmp/test_c.txt", "r");
    char buf[256];
    fgets(buf, sizeof(buf), f);
    fclose(f);
    printf("File read: %s\n", buf);
    return 0;
}
EOF
"$CLANG" --target=wasm32-wasi --sysroot="$WASI_SYSROOT" -o fileio_c.wasm fileio_c.c
echo "✅ fileio_c.wasm ($(ls -lh fileio_c.wasm | awk '{print $5}'))"

# C++ hello world
cat > hello.cpp << 'EOF'
#include <iostream>
#include <vector>
#include <string>
int main() {
    std::cout << "Hello from C++ WASM!" << std::endl;
    std::vector<std::string> langs = {"Go", "C", "C++", "Python"};
    std::cout << "Supported languages:" << std::endl;
    for (const auto& lang : langs) {
        std::cout << "  - " << lang << std::endl;
    }
    int sum = 0;
    for (int i = 1; i <= 100; i++) sum += i;
    std::cout << "Sum 1..100 = " << sum << std::endl;
    return 0;
}
EOF
"$CLANG" --target=wasm32-wasi --sysroot="$WASI_SYSROOT" -D_WASI_EMULATED_MMAN -o hello_cpp.wasm hello.cpp -lstdc++ 2>/dev/null || \
"$CLANG" --target=wasm32-wasi --sysroot="$WASI_SYSROOT" -o hello_cpp.wasm hello.cpp -lc++ -lc++abi 2>/dev/null || \
echo "⚠️ C++ WASM build failed, skipping hello_cpp.wasm"
echo "✅ hello_cpp.wasm ($(ls -lh hello_cpp.wasm | awk '{print $5}'))"

# ── 3. Windows cross-compile (mingw) ──
echo ""
echo "--- Windows Cross-Compilation ---"
sudo apt-get update -qq && sudo apt-get install -y -qq mingw-w64 > /dev/null 2>&1

# C → Windows .exe
cat > winhello_c.c << 'EOF'
#include <stdio.h>
int main() {
    printf("Hello from C! Real Windows executable.\n");
    return 0;
}
EOF
x86_64-w64-mingw32-gcc -static -o winhello_c.exe winhello_c.c
echo "✅ winhello_c.exe ($(ls -lh winhello_c.exe | awk '{print $5}'))"

# C++ → Windows .exe
cat > winhello_cpp.cpp << 'EOF'
#include <iostream>
#include <vector>
#include <string>
int main() {
    std::cout << "Hello from C++! Real Windows executable." << std::endl;
    std::vector<std::string> langs = {"Go", "C", "C++", "Python"};
    std::cout << "Supported: " << langs.size() << " languages" << std::endl;
    return 0;
}
EOF
x86_64-w64-mingw32-g++ -static -o winhello_cpp.exe winhello_cpp.cpp
echo "✅ winhello_cpp.exe ($(ls -lh winhello_cpp.exe | awk '{print $5}'))"

# ── 4. Linux native ──
echo ""
echo "--- Linux Native ---"
gcc -static -o linuxhello_c hello.c
echo "✅ linuxhello_c ($(ls -lh linuxhello_c | awk '{print $5}'))"
g++ -static -o linuxhello_cpp hello.cpp
echo "✅ linuxhello_cpp ($(ls -lh linuxhello_cpp | awk '{print $5}'))"

# ── Summary ──
echo ""
echo "=== Build Summary ==="
echo "WASM binaries:"
ls -lh *.wasm 2>/dev/null
echo "Windows executables:"
ls -lh *.exe 2>/dev/null
echo "Linux binaries:"
ls -lh linuxhello_* 2>/dev/null
echo "All artifacts ready."
