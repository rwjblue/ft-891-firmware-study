// Recover C674x interrupt/saved-B3/A3-link returns, constant register branches,
// orphaned functions, and provably constant B14 (DP) / AMR register context.
// @category FT891Study
import java.math.BigInteger;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashSet;
import java.util.regex.Pattern;

import ghidra.app.cmd.function.CreateFunctionCmd;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.address.AddressSet;
import ghidra.program.model.listing.FlowOverride;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.Instruction;
import ghidra.program.model.mem.MemoryBlock;
import ghidra.program.model.symbol.RefType;
import ghidra.program.model.symbol.SourceType;

public class C674xFlow extends GhidraScript {
    private static final Pattern B14_OFFSET_OP =
        Pattern.compile("^\\*\\+\\s*B14\\s*\\[\\s*(0x[0-9a-fA-F]+|[0-9]+)\\s*\\]$");

    @Override
    protected void run() throws Exception {
        if (!currentProgram.getLanguageID().toString().startsWith("C6000:")) {
            return;
        }
        var args = getScriptArgs();
        var freeSet = new AddressSet();
        if (args.length > 0 && !args[0].isEmpty()) {
            loadFreeRanges(Path.of(args[0]), freeSet);
        }
        var image = primaryImageBlock();
        var listing = currentProgram.getListing();
        var refs = currentProgram.getReferenceManager();
        var fm = currentProgram.getFunctionManager();

        // 1. Remove any stray instructions disassembled inside unloaded free L2 spans
        //    (for example, zero-filled low L2 reached via dsp_vec_reset -> 0x11800020).
        for (var range : freeSet) {
            monitor.checkCancelled();
            if (listing.getInstructions(new AddressSet(range), true).hasNext()) {
                listing.clearCodeUnits(range.getMinAddress(), range.getMaxAddress(), false);
            }
        }

        // 2. Classify architectural C674x interrupt/exception returns (B IRP / B NRP).
        var it = listing.getInstructions(true);
        while (it.hasNext()) {
            monitor.checkCancelled();
            var insn = it.next();
            if (insn.getFlowOverride() != FlowOverride.NONE) continue;
            if (isInterruptReturn(insn)) {
                insn.setFlowOverride(FlowOverride.RETURN);
            }
        }

        // 3. Convert single-target constant register branches (MVK/MVKH + B/BNOP reg,
        //    such as ISTP vector trampolines and far tail jumps) to direct CALL_RETURN
        //    so the decompiler does not treat them as unrecovered jump tables.
        var recoveredTargets = new LinkedHashSet<Address>();
        it = listing.getInstructions(true);
        while (it.hasNext()) {
            monitor.checkCancelled();
            var insn = it.next();
            if (!isBranchReg(insn) || insn.getFlowOverride() != FlowOverride.NONE) continue;
            if (!insn.getFlowType().isComputed() || insn.getFlowType().isTerminal()) continue;
            var targets = new LinkedHashSet<Address>();
            for (var ref : insn.getReferencesFrom()) {
                if (ref.getReferenceType().isFlow() && image.contains(ref.getToAddress())) {
                    targets.add(ref.getToAddress());
                }
            }
            if (targets.size() != 1) continue;
            Address target = targets.iterator().next();
            for (var ref : insn.getReferencesFrom()) {
                if (ref.getReferenceType().isFlow()) refs.delete(ref);
            }
            refs.addMemoryReference(
                insn.getAddress(), target, RefType.UNCONDITIONAL_CALL, SourceType.ANALYSIS, 0
            );
            insn.setFlowOverride(FlowOverride.CALL_RETURN);
            if (!freeSet.contains(target)) {
                recoveredTargets.add(target);
            }
        }

        fixupAllFunctionBodies(fm);

        // 4 & 5. Interleave saved-B3 / A3-link return classification, out-of-line
        //        epilog-helper (pop_rts) CALL_RETURN overrides, function-body fixup,
        //        and creation of newly detached call/resolved-branch targets.
        for (int pass = 0; pass < 4; pass++) {
            int changed = 0;
            it = listing.getInstructions(true);
            while (it.hasNext()) {
                monitor.checkCancelled();
                var insn = it.next();
                if (!isBranchReg(insn) || insn.getFlowOverride() != FlowOverride.NONE) continue;
                if (!insn.getFlowType().isComputed() || insn.getFlowType().isTerminal()) continue;
                if (hasFlowRef(insn)) continue;
                String reg = insn.getDefaultOperandRepresentation(0);
                var fn = getFunctionContaining(insn.getAddress());
                if (fn == null) continue;
                if (isSavedB3Return(fn, insn, reg) || (reg.equals("A3") && isA3LinkHelper(fn))) {
                    insn.setFlowOverride(FlowOverride.RETURN);
                    changed++;
                }
            }
            var fIt = fm.getFunctions(true);
            while (fIt.hasNext()) {
                monitor.checkCancelled();
                var fn = fIt.next();
                if (!isEpilogPopRtsHelper(fn)) continue;
                for (var ref : refs.getReferencesTo(fn.getEntryPoint())) {
                    if (!ref.getReferenceType().isCall() && !ref.getReferenceType().isJump()) {
                        continue;
                    }
                    var caller = listing.getInstructionAt(ref.getFromAddress());
                    if (caller != null && caller.getFlowOverride() == FlowOverride.NONE) {
                        caller.setFlowOverride(FlowOverride.CALL_RETURN);
                        changed++;
                    }
                }
            }
            if (changed > 0) {
                fixupAllFunctionBodies(fm);
            }
            var callTargets = new LinkedHashSet<Address>(recoveredTargets);
            it = listing.getInstructions(true);
            while (it.hasNext()) {
                monitor.checkCancelled();
                var insn = it.next();
                for (var ref : insn.getReferencesFrom()) {
                    if (!ref.getReferenceType().isCall()) continue;
                    Address to = ref.getToAddress();
                    if (image.contains(to) && !freeSet.contains(to) && getInstructionAt(to) != null) {
                        callTargets.add(to);
                    }
                }
            }
            int created = 0;
            for (var target : callTargets) {
                monitor.checkCancelled();
                if (getFunctionContaining(target) == null && getInstructionAt(target) != null) {
                    if (createFunction(target, null) != null) {
                        created++;
                    }
                }
            }
            if (changed == 0 && created == 0) break;
        }

        // 6. Propagate provably constant AMR (= 0 when never written) and constant
        //    TI C6000 near-data pointer B14 (when initialized once via MVK/MVKH).
        propagateConstantAmr(image);
        Long dp = findUniqueConstantB14();
        if (dp != null && image.contains(toAddr(dp))) {
            var b14 = currentProgram.getRegister("B14");
            if (b14 != null) {
                currentProgram.getProgramContext().setValue(
                    b14, image.getStart(), image.getEnd(), BigInteger.valueOf(dp)
                );
            }
            addB14DataRefs(dp, image);
        }
    }

    private void propagateConstantAmr(MemoryBlock image) throws Exception {
        var amr = currentProgram.getRegister("AMR");
        if (amr == null) return;
        var it = currentProgram.getListing().getInstructions(true);
        while (it.hasNext()) {
            monitor.checkCancelled();
            var insn = it.next();
            if (insn.toString().contains("AMR")) {
                return;
            }
        }
        currentProgram.getProgramContext().setValue(
            amr, image.getStart(), image.getEnd(), BigInteger.ZERO
        );
    }

    private Long findUniqueConstantB14() throws Exception {
        var listing = currentProgram.getListing();
        Long mvkLo = null;
        Long mvkhHi = null;
        var it = listing.getInstructions(true);
        while (it.hasNext()) {
            monitor.checkCancelled();
            var insn = it.next();
            boolean writesB14 = false;
            for (var obj : insn.getResultObjects()) {
                if (obj.toString().equals("B14")) {
                    writesB14 = true;
                    break;
                }
            }
            if (!writesB14) continue;
            String m = insn.getMnemonicString();
            String s = insn.toString();
            // Ignore callee-saved stack restores of B14 (and return delay-slot aggregates).
            if (insn.getFlowType().isTerminal() || (m.contains("LDW.") && s.contains("B15"))) {
                continue;
            }
            if (m.contains("MVK.") && !m.contains("MVKH.") && insn.getNumOperands() == 2
                && insn.getDefaultOperandRepresentation(1).equals("B14")) {
                if (mvkLo != null) return null;
                mvkLo = Long.decode(insn.getDefaultOperandRepresentation(0)) & 0xffffL;
            } else if (m.contains("MVKH.") && insn.getNumOperands() == 2
                && insn.getDefaultOperandRepresentation(1).equals("B14")) {
                if (mvkhHi != null) return null;
                mvkhHi = Long.decode(insn.getDefaultOperandRepresentation(0)) & 0xffffL;
            } else {
                return null;
            }
        }
        if (mvkLo == null || mvkhHi == null) return null;
        return (mvkhHi << 16) | mvkLo;
    }

    private void addB14DataRefs(long dp, MemoryBlock image) throws Exception {
        var listing = currentProgram.getListing();
        var refs = currentProgram.getReferenceManager();
        var it = listing.getInstructions(true);
        while (it.hasNext()) {
            monitor.checkCancelled();
            var insn = it.next();
            String m = insn.getMnemonicString();
            int scale = b14AccessScale(m);
            if (scale == 0) continue;
            boolean isStore = m.contains("ST");
            for (int i = 0; i < insn.getNumOperands(); i++) {
                String op = insn.getDefaultOperandRepresentation(i).trim();
                var matcher = B14_OFFSET_OP.matcher(op);
                if (!matcher.matches()) continue;
                long idx = Long.decode(matcher.group(1));
                Address target = toAddr(dp + idx * scale);
                if (!image.contains(target)) continue;
                refs.addMemoryReference(
                    insn.getAddress(), target,
                    isStore ? RefType.WRITE : RefType.READ,
                    SourceType.ANALYSIS, i
                );
            }
        }
    }

    private int b14AccessScale(String mnemonic) {
        String base = mnemonic;
        int dot = base.indexOf('.');
        if (dot >= 0) base = base.substring(0, dot);
        if (base.startsWith("_")) base = base.substring(1);
        int bracket = base.lastIndexOf(']');
        if (bracket >= 0) base = base.substring(bracket + 1);
        return switch (base) {
            case "LDB", "LDBU", "STB" -> 1;
            case "LDH", "LDHU", "STH" -> 2;
            case "LDW", "STW" -> 4;
            case "LDDW", "STDW" -> 8;
            default -> 0;
        };
    }

    private MemoryBlock primaryImageBlock() {
        MemoryBlock found = null;
        for (var block : currentProgram.getMemory().getBlocks()) {
            if (!block.isInitialized()) continue;
            if (found != null) {
                throw new IllegalStateException("Expected a single initialized image block");
            }
            found = block;
        }
        if (found == null) {
            throw new IllegalStateException("Missing initialized image block");
        }
        return found;
    }

    private void loadFreeRanges(Path map, AddressSet freeSet) throws Exception {
        for (var line : Files.readAllLines(map)) {
            monitor.checkCancelled();
            if (line.isEmpty()) continue;
            var fields = line.split("\t", -1);
            if (!fields[2].equals("free") || fields[1].isEmpty()) continue;
            int size = Integer.parseInt(fields[1]);
            if (size <= 0) continue;
            Address start = toAddr(Long.decode(fields[0]));
            freeSet.add(start, start.add(size - 1L));
        }
    }

    private void fixupAllFunctionBodies(ghidra.program.model.listing.FunctionManager fm) throws Exception {
        var fIt = fm.getFunctions(true);
        while (fIt.hasNext()) {
            monitor.checkCancelled();
            CreateFunctionCmd.fixupFunctionBody(currentProgram, fIt.next(), monitor);
        }
    }

    private boolean isInterruptReturn(Instruction insn) {
        String text = insn.toString().trim();
        return text.endsWith("B.S2 IRP") || text.endsWith("B.S2 NRP")
            || text.endsWith("B.S1 IRP") || text.endsWith("B.S1 NRP");
    }

    private boolean isBranchReg(Instruction insn) {
        String m = insn.getMnemonicString();
        return (m.endsWith("B.S1") || m.endsWith("B.S2")
            || m.endsWith("BNOP.S1") || m.endsWith("BNOP.S2"))
            && insn.getNumOperands() > 0;
    }

    private boolean hasFlowRef(Instruction insn) {
        for (var ref : insn.getReferencesFrom()) {
            if (ref.getReferenceType().isFlow()) return true;
        }
        return false;
    }

    private boolean isSavedB3Return(Function fn, Instruction branch, String reg) {
        if (!reg.matches("[AB]([0-9]|[12][0-9]|3[01])")) return false;
        var listing = currentProgram.getListing();
        boolean sawCopyFromB3 = false;
        var it = listing.getInstructions(fn.getBody(), true);
        while (it.hasNext()) {
            var insn = it.next();
            if (insn.getAddress().equals(branch.getAddress())) continue;
            for (var obj : insn.getResultObjects()) {
                if (!obj.toString().equals(reg)) continue;
                String m = insn.getMnemonicString();
                boolean isMvB3 = m.contains("MV.") && insn.getNumOperands() == 2
                    && insn.getDefaultOperandRepresentation(0).equals("B3")
                    && insn.getDefaultOperandRepresentation(1).equals(reg);
                boolean isOr0B3 = m.contains("OR.") && insn.getNumOperands() == 3
                    && insn.getDefaultOperandRepresentation(0).equals("0x0")
                    && insn.getDefaultOperandRepresentation(1).equals("B3")
                    && insn.getDefaultOperandRepresentation(2).equals(reg);
                if (isMvB3 || isOr0B3) {
                    sawCopyFromB3 = true;
                } else {
                    return false;
                }
            }
        }
        return sawCopyFromB3;
    }

    private boolean isA3LinkHelper(Function fn) {
        var listing = currentProgram.getListing();
        var it = listing.getInstructions(fn.getBody(), true);
        while (it.hasNext()) {
            var insn = it.next();
            for (var obj : insn.getResultObjects()) {
                if (obj.toString().equals("A3")) return false;
            }
        }
        int a3Callers = 0;
        int totalCallers = 0;
        for (var ref : currentProgram.getReferenceManager().getReferencesTo(fn.getEntryPoint())) {
            if (!ref.getReferenceType().isCall()) continue;
            totalCallers++;
            var caller = listing.getInstructionAt(ref.getFromAddress());
            if (caller != null && caller.toString().contains("CALLP.")
                && caller.toString().endsWith(",A3")) {
                a3Callers++;
            }
        }
        return totalCallers > 0 && a3Callers == totalCallers;
    }

    private boolean isEpilogPopRtsHelper(Function fn) {
        var listing = currentProgram.getListing();
        boolean popsB3 = false;
        boolean returnsViaB3 = false;
        var it = listing.getInstructions(fn.getBody(), true);
        while (it.hasNext()) {
            var insn = it.next();
            if (insn.getFlowType().isCall()) return false;
            String m = insn.getMnemonicString();
            String s = insn.toString();
            boolean isLoadB15 = (m.contains("LDW.") || m.contains("LDDW.")) && s.contains("B15");
            boolean isStore = m.contains("STW.") || m.contains("STDW.");
            if (isLoadB15) {
                for (var obj : insn.getResultObjects()) {
                    String r = obj.toString();
                    if (r.equals("B3") || r.equals("B3_B2") || r.equals("B3:B2")) {
                        popsB3 = true;
                    }
                }
            }
            if (isStore) {
                for (var obj : insn.getInputObjects()) {
                    String r = obj.toString();
                    if (r.equals("B3") || r.equals("B3_B2") || r.equals("B3:B2")) {
                        return false;
                    }
                }
            }
            if (isBranchReg(insn) && insn.getDefaultOperandRepresentation(0).equals("B3")) {
                returnsViaB3 = true;
            }
        }
        return popsB3 && returnsViaB3;
    }
}
