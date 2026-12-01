#!/bin/bash
set -e
echo "=== Building Go WASM Toolchain ==="
mkdir -p build && cd build

# 1. hello.wasm — basic Go WASM program
cat > hello.go << 'EOF'
package main
import "fmt"
func main() {
    fmt.Println("Hello from Go WASM!")
    fmt.Println("SamWebOS WASI Runtime test successful.")
}
EOF
GOOS=wasip1 GOARCH=wasm go build -o hello.wasm hello.go
echo "✅ hello.wasm built ($(ls -lh hello.wasm | awk '{print $5}'))"

# 2. echo.wasm — reads stdin, echoes to stdout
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
echo "✅ echo.wasm built ($(ls -lh echo.wasm | awk '{print $5}'))"

# 3. fileio.wasm — file read/write
cat > fileio.go << 'EOF'
package main
import (
    "fmt"
    "os"
)
func main() {
    os.WriteFile("/tmp/test.txt", []byte("Hello from Go WASM!"), 0644)
    data, _ := os.ReadFile("/tmp/test.txt")
    fmt.Println("File content:", string(data))
}
EOF
GOOS=wasip1 GOARCH=wasm go build -o fileio.wasm fileio.go
echo "✅ fileio.wasm built ($(ls -lh fileio.wasm | awk '{print $5}'))"

# 4. winhello.exe — real Windows executable
cat > winhello.go << 'EOF'
package main
import "fmt"
func main() {
    fmt.Println("Hello from SamWebOS! Real Windows executable.")
}
EOF
GOOS=windows GOARCH=amd64 go build -o winhello.exe winhello.go
echo "✅ winhello.exe built ($(ls -lh winhello.exe | awk '{print $5}'))"

# 5. linuxhello — real Linux binary
cat > linuxhello.go << 'EOF'
package main
import "fmt"
func main() {
    fmt.Println("Hello from SamWebOS! Real Linux x86_64 binary.")
}
EOF
GOOS=linux GOARCH=amd64 go build -o linuxhello linuxhello.go
echo "✅ linuxhello built ($(ls -lh linuxhello | awk '{print $5}'))"

echo ""
echo "=== Build Summary ==="
ls -lh *.wasm *.exe linuxhello 2>/dev/null
