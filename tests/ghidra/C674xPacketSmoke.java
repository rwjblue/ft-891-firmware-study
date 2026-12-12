// Synthetic packet decoder checks: compact headers and predicated returns.
// @category FT891Study
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;

import c6000.C6000PipelineCompiler;
import ghidra.program.model.address.AddressSet;
import ghidra.program.model.symbol.SourceType;

import ghidra.app.script.GhidraScript;
import ghidra.app.util.PseudoDisassembler;

public class C674xPacketSmoke extends GhidraScript {
    @Override
    protected void run() throws Exception {
        var memory = currentProgram.getMemory();
        // Header parallel bits 14:13 can match any of the three loop encodings.
        // Try three compact layouts with real loops in each packet's first word.
        String[] names = {"SPLOOP", "SPLOOPD", "SPLOOPW"};
        int[] variants = {0, 1, 3};
        int packets = 3 * names.length;
        for (int i = 0; i < packets; i++) {
            int variant = variants[i % names.length];
            int loopBits = (3 << 16) | (1 << 15) | (variant << 13);
            int layout = (1 << 6) | (1 << (i / names.length + 2));
            int predicate = i / names.length + (variant == 3 ? 1 : 0); // SPLOOPW requires creg != 0.
            memory.setInt(toAddr(i * 32 + 28), (14 << 28) | (layout << 21) | loopBits);
            memory.setInt(toAddr(i * 32), (predicate << 29) | (2 << 23) | loopBits);
        }
        // Synthetic register BNOP: target B3, five idle cycles. A skipped
        // conditional return falls through to the unconditional form.
        int ret = (1 << 23) | (3 << 18) | (5 << 13) | 0x362;
        int next = packets * 32;
        for (int invert = 0; invert < 2; invert++) {
            memory.setInt(toAddr(next + invert * 8), ret | (1 << 29) | (invert << 28));
            memory.setInt(toAddr(next + invert * 8 + 4), ret);
        }
        c6000.C6000PacketContext.prime(currentProgram, monitor);
        var decoder = new PseudoDisassembler(currentProgram);
        for (int i = 0; i < packets; i++) {
            String name = names[i % names.length];
            var loop = decoder.disassemble(toAddr(i * 32));
            if (loop == null || loop.getLength() != 4 || !loop.getMnemonicString().endsWith(name)) {
                throw new IllegalStateException("Lost ordinary " + name + " in packet " + i);
            }
            var header = decoder.disassemble(toAddr(i * 32 + 28));
            if (header == null || !header.getMnemonicString().equals("CPKT") || header.getLength() != 4) {
                throw new IllegalStateException("Lost compact header in packet " + i);
            }
        }
        for (int invert = 0; invert < 2; invert++) {
            var start = toAddr(next + invert * 8);
            var body = new AddressSet(start, start.add(7));
            var owner = currentProgram.getFunctionManager().createFunction(
                "conditional_return_" + invert, start, body, SourceType.USER_DEFINED);
            var result = new C6000PipelineCompiler(currentProgram, owner, Set.of()).compile(monitor);
            if (!result.covered().hasSameAddresses(body)) {
                throw new IllegalStateException("Lost register BNOP fallthrough");
            }
        }
        Files.writeString(Path.of(getScriptArgs()[0]), "PASS\n");
    }
}
